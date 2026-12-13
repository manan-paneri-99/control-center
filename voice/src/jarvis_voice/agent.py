"""Thin voice worker: joins a call room, talks from the briefing, returns the transcript."""

import base64
import json
import os
import statistics

import httpx
from livekit.agents import Agent, AgentSession, JobContext, WorkerOptions, cli
from livekit.agents.llm import ChatItem, ChatMessage
from livekit.agents.telemetry import set_tracer_provider
from livekit.plugins import anthropic, silero, smallestai
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

AGENT_NAME = "jarvis"
CALL_API = os.environ.get("JARVIS_CALL_API", "http://127.0.0.1:7319")
LLM_MODEL = "claude-haiku-5-5"
TTS_MODEL = os.environ.get("JARVIS_TTS_MODEL", "lightning_v3.1_pro")
TTS_VOICE = os.environ.get("JARVIS_TTS_VOICE")
CALL_RULES = (
    "You cannot take actions: you cannot create, change or send anything, including calendar "
    "events. When the owner agrees to a plan, block or task, say you will send it to them for "
    "approval. Never say it is done, set or booked. When the call wraps up, recap every decision "
    "made in it, as defined below; say no decisions were made only if there were none."
)


def summarize(items: list[ChatItem]) -> dict:
    """Transcript lines plus a latency breakdown for each agent reply."""
    messages = [i for i in items if isinstance(i, ChatMessage) and i.role in ("user", "assistant")]
    transcript = [{"role": m.role, "text": m.text_content} for m in messages if m.text_content]
    turns = []
    last_user: ChatMessage | None = None
    for m in messages:
        if m.role == "user":
            last_user = m
        elif "e2e_latency" in m.metrics:
            turn = {
                "e2e": m.metrics["e2e_latency"],
                "end_of_turn": last_user.metrics.get("end_of_turn_delay") if last_user else None,
                "llm_ttft": m.metrics.get("llm_node_ttft"),
                "tts_ttfb": m.metrics.get("tts_node_ttfb"),
            }
            turns.append({k: round(v, 3) if v is not None else None for k, v in turn.items()})
    return {"transcript": transcript, "turn_latencies": turns}


def langfuse_tracer(call_id: int) -> None:
    keys = f"{os.environ['LANGFUSE_PUBLIC_KEY']}:{os.environ['LANGFUSE_SECRET_KEY']}"
    exporter = OTLPSpanExporter(
        endpoint=f"{os.environ['LANGFUSE_BASE_URL']}/api/public/otel/v1/traces",
        headers={"Authorization": f"Basic {base64.b64encode(keys.encode()).decode()}"},
    )
    provider = TracerProvider()
    provider.add_span_processor(BatchSpanProcessor(exporter))
    set_tracer_provider(provider, metadata={"langfuse.session.id": f"call-{call_id}"})


async def entrypoint(ctx: JobContext) -> None:
    call_id = json.loads(ctx.job.metadata)["call_id"]
    langfuse_tracer(call_id)
    async with httpx.AsyncClient(base_url=CALL_API) as http:
        response = await http.get(f"/calls/{call_id}/briefing")
        response.raise_for_status()
        body = response.json()
    print(f"call {call_id}: agent joined ({body['kind']})")

    session = AgentSession(
        stt=smallestai.STT(model="pulse", language="en"),
        llm=anthropic.LLM(model=LLM_MODEL),
        tts=smallestai.TTS(model=TTS_MODEL, voice_id=TTS_VOICE),
        vad=silero.VAD.load(),
        turn_handling={
            "turn_detection": "vad",
            "endpointing": {"mode": "dynamic", "min_delay": 0.5},
            "interruption": {"min_duration": 0.8, "min_words": 2},
        },
    )

    async def report() -> None:
        payload = summarize(session.history.items)
        e2e = [t["e2e"] for t in payload["turn_latencies"]]
        median = statistics.median(e2e) if e2e else None
        print(f"call {call_id}: {len(payload['transcript'])} lines, median turn latency {median}s")
        async with httpx.AsyncClient(base_url=CALL_API) as http:
            response = await http.post(f"/calls/{call_id}/transcript", json=payload)
            print(f"call {call_id}: transcript saved, status {response.status_code}")
            response.raise_for_status()

    ctx.add_shutdown_callback(report)
    await session.start(agent=Agent(instructions=f"{body['briefing']}\n\n{CALL_RULES}\n\n{body['rules']}"), room=ctx.room)
    await session.generate_reply(
        instructions="Greet the owner briefly and start the call.", allow_interruptions=False
    )


if __name__ == "__main__":
    cli.run_app(WorkerOptions(entrypoint_fnc=entrypoint, agent_name=AGENT_NAME))
