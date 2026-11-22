from livekit.agents.llm import ChatMessage

from jarvis_voice.agent import summarize


def message(role, text, **metrics):
    return ChatMessage(role=role, content=[text], metrics=metrics)


def test_summarize_keeps_spoken_lines_and_a_latency_breakdown_per_reply():
    items = [
        message("assistant", "Morning! Two things today.", e2e_latency=3.2, llm_node_ttft=0.9),
        message("user", "Go on.", end_of_turn_delay=0.81234),
        message(
            "assistant",
            "First, the interview at five.",
            e2e_latency=1.4123,
            llm_node_ttft=0.5,
            tts_node_ttfb=0.21,
        ),
        message("system", "hidden"),
        message("assistant", ""),
    ]
    assert summarize(items) == {
        "transcript": [
            {"role": "assistant", "text": "Morning! Two things today."},
            {"role": "user", "text": "Go on."},
            {"role": "assistant", "text": "First, the interview at five."},
        ],
        "turn_latencies": [
            {"e2e": 3.2, "end_of_turn": None, "llm_ttft": 0.9, "tts_ttfb": None},
            {"e2e": 1.412, "end_of_turn": 0.812, "llm_ttft": 0.5, "tts_ttfb": 0.21},
        ],
    }


def test_summarize_empty_call():
    assert summarize([]) == {"transcript": [], "turn_latencies": []}
