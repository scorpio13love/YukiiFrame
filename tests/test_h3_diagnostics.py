"""Only allowlisted native diagnostics may reach job receipts."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import h3_video


class NativeErrors(unittest.TestCase):
    def fail_run(self, status, log):
        def spawn(*args, stdout, **kwargs):
            model = Path(root) / "private" / "model.safetensors"
            stdout.write(log + b"\nsecret-prompt " + str(model).encode())
            stdout.flush()
            proc = Mock(returncode=status)
            proc.poll.return_value = status
            return proc

        with (tempfile.TemporaryDirectory() as root, patch("subprocess.Popen", side_effect=spawn),
              self.assertRaises(RuntimeError) as raised):
            h3_video._run(Path(root), ["sd-cli"], dict(steps=3), Mock(), index=1, segments=4)
        text = str(raised.exception)
        self.assertNotIn("secret-prompt", text)
        self.assertNotIn("private", text)
        self.assertNotIn(root, text)
        self.assertIn("第 2/4 段", text)
        self.assertLess(len(text), 400)
        return text

    def test_fast_fail_is_not_an_oom_diagnosis(self):
        for status in (3221226505, -1073740791):
            text = self.fail_run(status, b"total params memory size = 28225.59MB (VRAM 28225.59MB)\n"
                                 b"[I] generate_video 512x512x56\n[I] sampling completed, taking 40s")
            self.assertIn("0xC0000409", text)
            self.assertIn("原因未确定", text)
            self.assertIn("采样结束", text)
            self.assertNotIn("分配失败", text)

    def test_final_stderr_chunk_and_split_cuda_marker(self):
        text = self.fail_run(3221226505, b"." * 65530 + b"CUDA error: out of memory")
        self.assertIn("显存分配失败", text)
        self.assertIn("每段帧数", text)

    def test_distinguish_runtime_host_and_unknown(self):
        self.assertIn("运行库", self.fail_run(0xC0000135, b""))
        self.assertIn("系统可用内存", self.fail_run(1, b"std::bad_alloc"))
        self.assertIn("系统可用内存", self.fail_run(0xC000012D, b""))
        self.assertIn("退出码 -9", self.fail_run(-9, b"unknown"))
        self.assertIn("写入视频", self.fail_run(1, b"[I] save result video"))
