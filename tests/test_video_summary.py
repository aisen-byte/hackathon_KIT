"""Интерфейс конспекта видео с таймкодами (YouTube, VK Video, RuTube)."""

import os
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import app


class VideoSummaryTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._env_backup = {
            name: os.environ.get(name)
            for name in ("GIGACHAT_CREDENTIALS", "DATABASE_URL")
        }
        os.environ.pop("GIGACHAT_CREDENTIALS", None)
        os.environ["DATABASE_URL"] = (
            "sqlite:///" + (Path(self._tmp.name) / "test.db").as_posix()
        )
        self._client_context = TestClient(app)
        self.client = self._client_context.__enter__()
        login = self.client.post(
            "/api/auth/login",
            json={"login": "teacher", "password": "teacher123"},
        )
        self.assertEqual(login.status_code, 200)

    def tearDown(self) -> None:
        self._client_context.__exit__(None, None, None)
        for name, value in self._env_backup.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
        self._tmp.cleanup()

    def test_demo_video_summary_for_supported_platforms(self) -> None:
        cases = [
            ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube"),
            ("https://youtu.be/dQw4w9WgXcQ", "youtube"),
            ("https://vk.com/video-123456_789012345", "vk"),
            ("https://vkvideo.ru/video-123456_789012345", "vk"),
            ("https://rutube.ru/video/abcdef123456/", "rutube"),
        ]
        for url, platform in cases:
            with self.subTest(url=url):
                response = self.client.post("/api/video-summary", json={"url": url})
                self.assertEqual(response.status_code, 200)
                body = response.json()
                self.assertEqual(body["platform"], platform)
                self.assertEqual(body["source_url"], url)
                self.assertTrue(body["is_demo"])
                self.assertTrue(body["summary"])
                self.assertGreaterEqual(len(body["chapters"]), 1)
                self.assertEqual(body["chapters"][0]["start_seconds"], 0)

    def test_rejects_unsupported_and_invalid_urls(self) -> None:
        for url in (
            "",
            "не ссылка",
            "https://example.com/watch?v=123456",
            "ftp://youtube.com/watch?v=dQw4w9WgXcQ",
            "https://www.youtube.com/channel/UC123456",
        ):
            with self.subTest(url=url):
                response = self.client.post("/api/video-summary", json={"url": url})
                self.assertEqual(response.status_code, 422)
                self.assertTrue(response.json().get("detail"))


if __name__ == "__main__":
    unittest.main()
