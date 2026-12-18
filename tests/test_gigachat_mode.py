"""Провайдер GigaChat: анализ, транскрибация и конспект видео."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.ai_service import (
    AIServiceError,
    _estimated_video_blocks,
    summarize_video_transcript,
)
from backend.demo_service import build_demo_analysis
from backend.gigachat_service import AudioTranscript
from backend.main import app
from backend.schemas import VideoChapter, VideoSummaryContent

GIGACHAT_TRANSCRIPT = "Здравствуйте, ребята. Сегодня разберём циклы."
GIGACHAT_ANALYSIS = build_demo_analysis().model_dump_json()


class GigaChatModeTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._env_backup = {
            name: os.environ.get(name)
            for name in ("GIGACHAT_CREDENTIALS", "DATABASE_URL")
        }
        os.environ["GIGACHAT_CREDENTIALS"] = "dummy-gigachat-key"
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

    def test_analyze_uses_gigachat(self) -> None:
        transcript = AudioTranscript(
            transcript=GIGACHAT_TRANSCRIPT,
            duration_seconds=3.0,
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

    def test_video_summary_reports_ai_error_instead_of_500(self) -> None:
        with patch(
            "backend.main.summarize_video_url",
            side_effect=AIServiceError("GigaChat временно недоступен.", 502),
        ):
            response = self.client.post(
                "/api/video-summary",
                json={"url": "https://www.youtube.com/watch?v=bq6GUVHTEpw"},
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(
            response.json()["detail"], "GigaChat временно недоступен."
        )

    def test_video_timeline_estimates_blocks(self) -> None:
        transcript = " ".join(["слово"] * 400)
        blocks = _estimated_video_blocks(transcript, 160.0)
        self.assertGreaterEqual(len(blocks), 2)
        self.assertEqual(blocks[0][0], 0)
        starts = [start for start, _ in blocks]
        self.assertEqual(starts, sorted(set(starts)))
        self.assertLessEqual(max(starts), 160)

    def test_video_summary_uses_gigachat(self) -> None:
        content = VideoSummaryContent(
            summary="Кратко о видео.",
            key_points=["Первый тезис."],
            chapters=[VideoChapter(start_seconds=0, title="Начало", summary="Вступление.")],
        )
        with patch(
            "backend.gigachat_service.chat_json",
            return_value=content.model_dump_json(),
        ) as chat_mock:
            result = summarize_video_transcript(" ".join(["слово"] * 400), 160.0)

        self.assertEqual(result.summary, "Кратко о видео.")
        self.assertEqual(result.chapters[0].start_seconds, 0)
        chat_mock.assert_called_once()


if __name__ == "__main__":
    unittest.main()
