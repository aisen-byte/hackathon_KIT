"""Провайдер GigaChat: без GROQ_API_KEY анализ идёт через GigaChat."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.demo_service import build_demo_analysis
from backend.gigachat_service import AudioSegment, AudioTranscript
from backend.main import app

GIGACHAT_TRANSCRIPT = "Здравствуйте, ребята. Сегодня разберём циклы."
GIGACHAT_ANALYSIS = build_demo_analysis().model_dump_json()


class GigaChatModeTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._env_backup = {
            name: os.environ.get(name)
            for name in ("GROQ_API_KEY", "GIGACHAT_CREDENTIALS", "DATABASE_URL")
        }
        os.environ.pop("GROQ_API_KEY", None)
        os.environ["GIGACHAT_CREDENTIALS"] = "dummy-gigachat-key"
        os.environ["DATABASE_URL"] = (
            "sqlite:///" + (Path(self._tmp.name) / "test.db").as_posix()
        )
        self._client_context = TestClient(app)
        self.client = self._client_context.__enter__()

    def tearDown(self) -> None:
        self._client_context.__exit__(None, None, None)
        for name, value in self._env_backup.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
        self._tmp.cleanup()

    def test_analyze_uses_gigachat_when_groq_key_missing(self) -> None:
        transcript = AudioTranscript(
            transcript=GIGACHAT_TRANSCRIPT,
            duration_seconds=3.0,
            segments=[
                AudioSegment(
                    start=0.0,
                    end=3.0,
                    text=GIGACHAT_TRANSCRIPT,
                )
            ],
        )
        with (
            patch(
                "backend.gigachat_service.transcribe_audio",
                return_value=transcript,
            ) as transcribe_mock,
            patch(
                "backend.gigachat_service.chat_json",
                return_value=GIGACHAT_ANALYSIS,
            ) as chat_mock,
        ):
            response = self.client.post(
                "/api/analyze",
                files={"file": ("urok.wav", b"RIFF-demo-audio", "audio/wav")},
            )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["transcript"], GIGACHAT_TRANSCRIPT)
        transcribe_mock.assert_called_once()
        chat_mock.assert_called_once()


if __name__ == "__main__":
    unittest.main()
