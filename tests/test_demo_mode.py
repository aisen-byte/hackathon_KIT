"""Проверка демо-режима: анализ работает без ключа GigaChat."""

import os
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import app


class DemoModeTestCase(unittest.TestCase):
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

    def test_analyze_without_key_returns_demo_report(self) -> None:
        response = self.client.post(
            "/api/analyze",
            files={"file": ("urok.webm", b"demo-audio", "audio/webm")},
        )
        self.assertEqual(response.status_code, 201)
        report = response.json()

        self.assertEqual(report["teacher_name"], "Анна Иванова")
        self.assertEqual(report["filename"], "urok.webm")
        self.assertTrue(report["transcript"])
        self.assertIn(report["overall_score"], range(1, 11))
        self.assertEqual(
            report["speech_metrics"]["tempo"]["rating"], "нормальный"
        )

        transcript = report["transcript"]
        for stage in report["checklist"].values():
            self.assertIn(stage["status"], ("passed", "partial", "failed"))
            if stage["quote"]:
                self.assertIn(stage["quote"], transcript)
        for filler in report["speech_metrics"]["filler_words"]:
            for quote in filler["quotes"]:
                self.assertIn(quote, transcript)
        for quote in report["methodist_view"]["problem_quotes"]:
            self.assertIn(quote, transcript)

        history = self.client.get("/api/history").json()
        self.assertEqual([item["id"] for item in history], [report["id"]])

        fetched = self.client.get(f"/api/report/{report['id']}")
        self.assertEqual(fetched.status_code, 200)
        self.assertEqual(fetched.json()["transcript"], transcript)

    def test_validation_still_runs_without_key(self) -> None:
        wrong_format = self.client.post(
            "/api/analyze",
            files={"file": ("notes.txt", b"text", "text/plain")},
        )
        self.assertEqual(wrong_format.status_code, 400)

        empty_file = self.client.post(
            "/api/analyze",
            files={"file": ("urok.webm", b"", "audio/webm")},
        )
        self.assertEqual(empty_file.status_code, 400)

    def test_placeholder_key_also_uses_demo_mode(self) -> None:
        os.environ["GIGACHAT_CREDENTIALS"] = "your_gigachat_key"
        response = self.client.post(
            "/api/analyze",
            files={"file": ("urok.mp3", b"demo-audio", "audio/mpeg")},
        )
        self.assertEqual(response.status_code, 201)


if __name__ == "__main__":
    unittest.main()
