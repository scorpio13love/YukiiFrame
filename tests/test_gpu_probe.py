"""Only public, aggregate device statistics enter the queue and the device panel."""
import subprocess
import unittest
from unittest.mock import patch

import server


class ProbeTest(unittest.TestCase):
    def probe(self, output, visible="", error=None):
        with patch.dict("os.environ", CUDA_VISIBLE_DEVICES=visible), patch(
                "server.subprocess.check_output", return_value=output, side_effect=error) as call:
            result = server.gpu_info()
            self.assertEqual(call.call_args.kwargs["timeout"], 4)
            args, = call.call_args.args
            self.assertEqual(args[0], "nvidia-smi")
            self.assertIn("--query-gpu=name,memory.total,memory.free,utilization.gpu", args)
            return result, args

    def test_numeric_mask_and_comma_in_device_name(self):
        result, args = self.probe("GPU, Pro, 24576,21601, 0\r\nOther, 128,1, 90", " 2,0")
        self.assertEqual(args[1:3], ["-i", "2"])
        self.assertEqual(result, dict(name="GPU, Pro", total_mb=24576, free_mb=21601, utilization=0))

    def test_uuid_not_in_result(self):
        result, args = self.probe("GPU, 8192, 500, N/A", "GPU-abcd-1234")
        self.assertEqual(args[1:3], ["-i", "GPU-abcd-1234"])
        self.assertEqual(result, dict(name="GPU", total_mb=8192, free_mb=500, utilization=None))

    def test_unsupported_metrics(self):
        result, args = self.probe("GPU, [Not Supported], 1024, 100")
        self.assertNotIn("-i", args)
        self.assertEqual(result, dict(name="GPU", total_mb=0, free_mb=0, utilization=100))
        for load in ("101", "-1", "unknown"):
            self.assertIsNone(self.probe(f"GPU, 2048, 2000, {load}")[0]["utilization"])

    def test_driver_unavailable(self):
        for error in (FileNotFoundError(), subprocess.TimeoutExpired("nvidia-smi", 4),
                      subprocess.CalledProcessError(1, "nvidia-smi"), None):
            for data in ("", "unexpected output"):
                with self.subTest(error=error, data=data):
                    result, _ = self.probe(data, error=error)
                    self.assertEqual(result["total_mb"], 0)
                    self.assertIsNone(result.get("utilization"))
