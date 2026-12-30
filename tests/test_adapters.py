"""Synthetic local UNet weights and model recipes, no inference libraries required."""
import asyncio
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import adapters
from catalog import scan
from server import create_app


LAYER = "mid_block.attentions.0.transformer_blocks.0.attn2.to_k"
PREFIX = "unet." + LAYER + ".lora_"


def tensors(path, shapes):
    header = {"__metadata__": {"format": "pt", "name": "private-metadata"}}
    offset = 0
    for key, shape in shapes.items():
        end = offset + 2 * math.prod(shape)
        header[key] = dict(dtype="F16", shape=shape, data_offsets=[offset, end])
        offset = end
    data = json.dumps(header).encode()
    data += b" " * (-len(data) % 8)
    path.write_bytes(len(data).to_bytes(8, "little") + data + bytes(offset))


def pair(path, dimension=768):
    tensors(path, {PREFIX+"A.weight": [2, dimension], PREFIX+"B.weight": [4, 2]})


def base_model(path):
    # Just enough local Diffusers structure to exercise the real scanner.
    path.mkdir()
    index = {"_class_name": "StableDiffusionPipeline"}
    for name in ("unet", "vae", "text_encoder", "tokenizer", "scheduler"):
        folder = path / name
        folder.mkdir()
        index[name] = ["diffusers", "Component"]
        if name == "tokenizer":
            files = ("tokenizer_config.json", "vocab.json", "merges.txt")
        elif name == "scheduler":
            files = ("scheduler_config.json",)
        else:
            files = ("config.json",)
            stem = "model" if name == "text_encoder" else "diffusion_pytorch_model"
            tensors(folder / (stem + ".safetensors"), {"weight": [1, 1]})
        for file in files:
            (folder / file).write_text('{"version":1}', encoding="utf-8")
    (path / "model_index.json").write_text(json.dumps(index), encoding="utf-8")


class AdapterWeights(unittest.TestCase):
    def test_kohya_projection_and_alpha(self):
        prefix = "lora_unet_down_blocks_1_attentions_0_transformer_blocks_0_attn2_to_"
        tensors(self.path, {prefix+"k.lora_down.weight": [4, 768],
                            prefix+"k.lora_up.weight": [320, 4], prefix+"k.alpha": [],
                            prefix+"out_0.lora_down.weight": [4, 320],
                            prefix+"out_0.lora_up.weight": [320, 4]})
        family, pairs = adapters.inspect_weights(self.path)
        self.assertEqual(family, "SD")
        self.assertIn("alpha", pairs["down_blocks.1.attentions.0.transformer_blocks.0.attn2.to_k"])
        self.assertIn("down_blocks.1.attentions.0.transformer_blocks.0.attn2.to_out.0", pairs)
        self.assertEqual(scan([self.path])[0]["adapter_family"], "SD")

    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "style.safetensors"

    def test_identifies_families_from_cross_attention_not_filename(self):
        for dim, family in ((768, "SD"), (2048, "SDXL")):
            pair(self.path, dim)
            actual, pairs = adapters.inspect_weights(self.path)
            self.assertEqual(actual, family)
            self.assertEqual(set(pairs[LAYER]), {"A", "B"})
            item, = scan([self.path])
            self.assertEqual((item["kind"], item["adapter_family"]), ("LoRA", family))
            self.assertFalse(item["ready"])

    def test_wrong_rank_missing_partner_unsupported_layer_and_family(self):
        a, b = PREFIX+"A.weight", PREFIX+"B.weight"
        for shapes in ({a: [2, 768]}, {a: [2, 768], b: [4, 3]},
                       {a: [2, 1024], b: [4, 2]},
                       {a: [2, 768], b: [4, 2], "extra": [1, 1]},
                       {a: [2, 768], b: [4, 2], a.replace("to_k", "to_v"): [2, 2048],
                        b.replace("to_k", "to_v"): [4, 2]}):
            with self.subTest(shapes=shapes):
                tensors(self.path, shapes)
                with self.assertRaises(ValueError):
                    adapters.inspect_weights(self.path)
                self.assertNotIn("adapter_family", adapters.describe(self.path))

    def test_truncated_payload_and_bad_offsets_are_not_advertised(self):
        pair(self.path)
        raw = self.path.read_bytes()
        gap = raw.replace(b"[0, 3072]", b"[1, 3073]")
        self.assertNotEqual(raw, gap)
        for broken in (raw[:-1], raw+b"x", gap, bytes([255])*12):
            self.path.write_bytes(broken)
            with self.assertRaises(ValueError):
                adapters.inspect_weights(self.path)
            item, = scan([self.path])
            self.assertFalse(item["ready"])
            self.assertNotIn("adapter_family", item)


class AdapterAPI(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.models = root / "private-weights"
        self.models.mkdir()
        self.output, self.library = root / "outputs", root / "library"
        self.file = self.library / "adapters.json"
        base_model(self.models / "Base")
        self.style = self.models / "Brush.safetensors"
        pair(self.style)
        pair(self.models / "XL.safetensors", 2048)
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        self.enterContext(patch("server.gpu_info", return_value={}))
        self.engine = Mock(loaded_path=None, loaded_id=None)
        self.engine.generate.return_value = Image.new("RGB", (256, 256))
        self.ids = {m["name"]: m["id"] for m in scan([self.models])}
        self.recipe = dict(base_id=self.ids["Base"], adapter_id=self.ids[self.style.name],
                           adapter_scale=1)

    def client(self):
        return TestClient(TestServer(create_app([self.models], self.output,
                                                engine=self.engine, library=self.library)))

    def check_public(self, body):
        text = json.dumps(body)
        for field in ("private-weights", "private-metadata", '"path"', "base_path", "adapter_path"):
            self.assertNotIn(field, text)

    async def post(self, client, payload, status=200):
        response = await client.post("/api/models/adapters", json=payload)
        body = await response.json()
        self.assertEqual(response.status, status, body)
        self.check_public(body)
        return body

    async def inventory(self, client):
        result = await (await client.get("/api/models")).json()
        self.check_public(result)
        return {m["id"]: m for m in result["models"]}

    async def test_recipe_survives_restart_dispatches_and_removes_without_touching_weights(self):
        original = self.style.read_bytes()
        async with self.client() as api:
            result = await self.post(api, self.recipe)
            self.assertEqual(set(result), {"id"})
            key = result["id"]
            self.assertRegex(key, r"^[a-f0-9]{24}$")
            self.assertEqual(await self.post(api, dict(self.recipe, adapter_scale=1.0)), result)
            self.assertEqual(json.loads(self.file.read_bytes()), [self.recipe])
            await self.post(api, dict(self.recipe, base_id=key), 400)
        async with self.client() as api:
            variant = (await self.inventory(api))[key]
            self.assertTrue(variant["ready"])
            self.assertEqual(variant["provider"], "diffusers-image")
            self.assertEqual(variant["modes"], ["txt2img", "img2img"])
            self.assertEqual({k: variant[k] for k in self.recipe}, self.recipe)
            response = await api.post("/api/jobs", json=dict(
                model_id=key, width=256, height=256, prompt="coastal lighthouse"))
            self.assertEqual(response.status, 202)
            job = await response.json()
            for _ in range(100):
                job = await (await api.get("/api/jobs/"+job["id"])).json()
                if job["status"] not in ("running", "queued"):
                    break
                await asyncio.sleep(.02)
            self.assertEqual(job["status"], "done", job)
            self.check_public(job)
            self.check_public(json.loads((self.output / (job["id"]+".json")).read_bytes()))
            self.assertEqual(Path(self.engine.generate.call_args.kwargs["model"]["adapter_path"]), self.style)
            self.assertEqual(await self.post(api, dict(remove_id=key)), result)
            self.assertNotIn(key, await self.inventory(api))
            self.assertEqual(json.loads(self.file.read_bytes()), [])
        async with self.client() as api:
            self.assertNotIn(key, await self.inventory(api))
        self.assertEqual(self.style.read_bytes(), original)

    async def test_ordered_stack_reloads_and_each_weight_contributes_to_cache_key(self):
        for name in ("Cloud", "Light", "Rain"):
            pair(self.models / (name + ".safetensors"))
        items = scan([self.models])
        inventory = {m["id"]: m for m in items}
        entries = [dict(adapter_id=m["id"], adapter_scale=.25)
                   for m in items if m.get("adapter_family") == "SD"]
        self.assertEqual(len(entries), 4)
        request = dict(base_id=self.ids["Base"], adapters=entries)
        combined = adapters.combine(inventory, request)
        self.assertEqual(combined["size_bytes"], inventory[self.ids["Base"]]["size_bytes"]
                         + sum(inventory[item["adapter_id"]]["size_bytes"] for item in entries))
        identity = adapters.adapter_identity(combined)
        self.assertEqual(len(identity), 4)
        adjusted = dict(request, adapters=entries[:-1] + [dict(entries[-1], adapter_scale=.5)])
        self.assertNotEqual(adapters.adapter_identity(adapters.combine(inventory, adjusted)), identity)
        async with self.client() as api:
            key = (await self.post(api, request))["id"]
            self.assertEqual(key, combined["id"])
            self.assertNotEqual(key, (await self.post(api, adjusted))["id"])
            self.assertNotEqual(key, (await self.post(api, dict(request, adapters=entries[::-1])))["id"])
            await self.post(api, dict(request, base_id=key), 400)
        async with self.client() as api:
            self.assertEqual((await self.inventory(api))[key]["adapters"], entries)
            self.assertEqual(json.loads(self.file.read_bytes())[0], request)
            path = Path(combined["adapter_paths"][-1])
            path.unlink()
            with self.assertRaisesRegex(ValueError, "LoRA 文件不可用"):
                adapters.adapter_identity(combined)
            self.assertNotIn(key, await self.inventory(api))
            pair(path)
            self.assertIn(key, await self.inventory(api))
            await self.post(api, dict(remove_id=key))
            self.assertNotIn(key, await self.inventory(api))

    async def test_reject_partial_duplicate_and_mixed_stacks_and_keep_legacy_id(self):
        part = dict(adapter_id=self.recipe["adapter_id"], adapter_scale=1)
        request = dict(base_id=self.ids["Base"], adapters=[part])
        async with self.client() as api:
            for invalid in (None, [], {}, "style", [part, None], [part, part], [part]*5,
                            [part, dict(part, adapter_scale=.5)], [dict(part, adapter_path="bad")],
                            [part, dict(part, adapter_id=self.ids["XL.safetensors"])]):
                await self.post(api, dict(request, adapters=invalid), 400)
            await self.post(api, dict(request, **part), 400)
            self.assertFalse(self.file.exists())
            self.assertEqual(await self.post(api, request), await self.post(api, self.recipe))
            self.assertEqual(json.loads(self.file.read_bytes()), [self.recipe])

    async def test_incompatible_broken_or_untrusted_inputs_never_persist(self):
        async with self.client() as api:
            for changes in (dict(adapter_id=self.ids["XL.safetensors"]),
                            dict(adapter_id=self.ids["Base"]), dict(adapter_path="private-weights"),
                            dict(base_id="unknown"), dict(adapter_scale=True), dict(adapter_scale=.01),
                            dict(adapter_scale=.71), dict(adapter_scale=1.55)):
                await self.post(api, {**self.recipe, **changes}, 400)
            self.style.write_bytes(self.style.read_bytes()[:-1])
            await self.inventory(api)
            await self.post(api, self.recipe, 400)
            self.assertFalse(self.file.exists())
            self.engine.generate.assert_not_called()

    async def test_missing_weight_recovers_on_rescan_without_changing_recipe(self):
        async with self.client() as api:
            key = (await self.post(api, self.recipe))["id"]
            self.style.unlink()
            self.assertNotIn(key, await self.inventory(api))
            pair(self.style)
            self.assertIn(key, await self.inventory(api))
            self.assertEqual(json.loads(self.file.read_bytes()), [self.recipe])

    async def test_failed_write_and_unreadable_recipe_do_not_overwrite_config(self):
        async with self.client() as api:
            key = (await self.post(api, self.recipe))["id"]
            saved = self.file.read_bytes()
            with patch("adapters.os.replace", side_effect=OSError("private-weights")):
                await self.post(api, dict(remove_id=key), 500)
            self.assertEqual(self.file.read_bytes(), saved)
            self.assertIn(key, await self.inventory(api))
        self.file.write_bytes(b"[")
        async with self.client() as api:
            await self.post(api, self.recipe, 400)
            self.assertEqual(self.file.read_bytes(), b"[")

    async def test_editor_cannot_save_recipes(self):
        with patch.dict("os.environ", YUKII_RUNTIME="editor"):
            async with self.client() as api:
                await self.post(api, self.recipe, 400)
                self.assertFalse(self.file.exists())
                self.assertTrue(all(not m["modes"] for m in (await self.inventory(api)).values()))
