"""Optional stdio companion for arranging projects with an agent."""

from functools import wraps
from typing import Annotated, Literal

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import ConfigDict, Field, StrictFloat, StrictInt, with_config
from typing_extensions import NotRequired, TypedDict

from studio import (
    MAX_BARS, MAX_BPM, MAX_TRACKS, MIN_BPM, ProjectConflict, ResonatorRoot, ResonatorChord,
    create_project, list_projects, list_sounds, read_project,
    read_sound_recipe, update_project, update_track_effects,
)


@with_config(ConfigDict(extra="forbid", strict=True))
class WavSource(TypedDict):
    kind: Literal["wav"]
    path: str


@with_config(ConfigDict(extra="forbid", strict=True))
class RecipeSource(TypedDict):
    kind: Literal["recipe"]
    recipe: dict


@with_config(ConfigDict(extra="forbid", strict=True))
class AutomationPoint(TypedDict):
    beat: Annotated[float, Field(ge=0, le=MAX_BARS * 4)]
    value: float


@with_config(ConfigDict(extra="forbid", strict=True))
class EffectAutomation(TypedDict, total=False):
    volume: list[AutomationPoint]
    pitch: list[AutomationPoint]
    delay: list[AutomationPoint]
    space: list[AutomationPoint]
    phaser: list[AutomationPoint]
    filter: list[AutomationPoint]
    freeze: list[AutomationPoint]
    cloud: list[AutomationPoint]
    resonator: list[AutomationPoint]
    flanger: list[AutomationPoint]
    dub: list[AutomationPoint]


@with_config(ConfigDict(extra="forbid", strict=True))
class TrackEffects(TypedDict, total=False):
    volume: float
    pitch: float
    delay: float
    space: float
    phaser: float
    filter: float
    freeze: float
    cloud: float
    cloudSize: float
    cloudDensity: float
    cloudSpray: float
    cloudJitter: float
    resonator: float
    flanger: float
    dub: float
    resonatorRoot: ResonatorRoot
    resonatorChord: ResonatorChord
    delayBeats: float
    feedback: float
    automation: EffectAutomation


@with_config(ConfigDict(extra="forbid", strict=True))
class Track(TypedDict):
    id: str
    name: str
    source: WavSource | RecipeSource
    loopBars: Annotated[int, Field(ge=1, le=MAX_BARS)]
    starts: list[int]
    gainDb: float
    pan: float
    cutoff: float
    offset: float
    reverse: bool
    muted: bool
    fx: NotRequired[TrackEffects]


Tempo = Annotated[StrictFloat, Field(ge=MIN_BPM, le=MAX_BPM)]
BarCount = Annotated[StrictFloat, Field(ge=1, le=MAX_BARS, multiple_of=0.25)]
Tracks = Annotated[list[Track], Field(max_length=MAX_TRACKS)]


def list_studio_sounds() -> dict[str, object]:
    """List local WAV paths. Check hasRecipe for a possible recipe sidecar.

    Optional voidCurves describe motion already rendered into the audio, in source seconds.
    Studio stores editable automation in track.fx.automation, in song beats.
    """
    return {"sounds": list_sounds()}


def read_studio_sound_recipe(path: str) -> dict[str, object]:
    """Read and validate the same-stem Antipode recipe for a library WAV path."""
    return read_sound_recipe(path)


def list_studio_projects() -> dict[str, object]:
    """List editable Antipode Studio projects on this Mac."""
    return {"projects": list_projects()}


def read_studio_project(project_id: str) -> dict[str, object]:
    """Open a saved project. The result includes its current revision and complete arrangement."""
    return read_project(project_id)


def create_studio_project(title: str, bpm: Tempo, bars: BarCount, tracks: Tracks) -> dict[str, object]:
    """Create an arrangement. Use zero-based starts divisible by loopBars,
    workspace-relative WAV paths, cutoff in Hz and offset in seconds.
    """
    return create_project(dict(title=title, bpm=bpm, bars=bars, tracks=tracks))


def update_studio_project(project_id: str, revision: StrictInt, title: str, bpm: Tempo,
                          bars: BarCount, tracks: Tracks) -> dict[str, object]:
    """Replace the arrangement at its current revision. Include each track's fx to keep it.
    For effects alone, use update_studio_track_effects.
    """
    return update_project(project_id, dict(revision=revision, title=title, bpm=bpm, bars=bars, tracks=tracks))


def update_studio_track_effects(project_id: str, revision: StrictInt, track_id: str,
                                fx: TrackEffects) -> dict[str, object]:
    """Patch one track at the current project revision.

    volume scales post-fader gain from 0 to 1 (default 1). pitch uses -12 to 12 semitones.
    delay, space, phaser, filter, freeze, cloud, resonator, flanger and dub use 0 to 1 (default 0).
    Set cloudSize (0.015 to 0.5 s), cloudDensity (2 to 48 grains/s), cloudSpray (0 to 1) and
    cloudJitter (0 to 12 semitones) to shape the granular cloud. Use resonatorRoot and
    resonatorChord to retune the resonator (default D minor). dub adds a filtered stereo echo.
    delayBeats accepts 0.25, 0.5, 0.75, 1, 1.5 or 2. feedback ranges from 0 to 0.85.

    Only supplied automation lanes are replaced. Send [] to clear a lane. Use up to 128 points
    per lane in strictly increasing order. Count quarter-note beats from the start of the song
    (4 per bar, seconds * BPM / 60). Values ramp linearly from the base setting at beat 0
    unless a beat-0 point overrides it, then hold after the final point.
    A four-bar fade-in uses {"automation":{"volume":[{"beat":0,"value":0},{"beat":16,"value":1}]}}.
    """
    return update_track_effects(project_id, revision, track_id, fx)


def tool_errors(function):
    @wraps(function)
    def call(*args, **kwargs):
        try:
            return function(*args, **kwargs)
        except (ValueError, OSError, ProjectConflict) as error:
            raise ToolError(str(error)) from error

    return call


def main():
    server = MCPServer(
        "antipode-studio",
        version="0.1.0",
        instructions=(
            "Create and edit local projects for Antipode Studio. Use the separate Antipode MCP for DSP render and analysis. "
            f"Use {MIN_BPM}–{MAX_BPM} BPM, 1–{MAX_BARS} bars in 4/4 ending on a whole beat, "
            f"and at most {MAX_TRACKS} tracks. "
            "Each track requires id (unique, 1–64 ASCII letters, digits, hyphens or underscores), name, "
            "source ({kind:'wav', path:'relative.wav'} in the Antipode workspace or {kind:'recipe', recipe:{duration,layers,...}}), "
            f"loopBars (whole bars, 1–{MAX_BARS}), starts (zero-based bar indexes divisible by loopBars), "
            "gainDb (-36 to 6), pan (-1 to 1), cutoff (80 to 20000 Hz), offset (source start in seconds, 0 to 300), "
            "reverse (boolean), muted (boolean). A shorter source leaves silence within its clip. "
            "Track fx is optional. Volume defaults to 1 (0..1 post-fader automation multiplier). Pitch defaults to 0 semitones. Delay, space, phaser, filter, freeze, cloud, resonator, flanger and dub default to 0. "
            "delayBeats defaults to .75 and feedback to .35. "
            "Use update_studio_track_effects to change static effects and draw song-time automation without rewriting the arrangement. "
            "To keep an existing recording, use its WAV path. To edit synthesis, use an inline recipe with its complete layers and effects. "
            "Read before updating. If the revision has changed, reread and merge before retrying."
        ),
    )
    for function in (list_studio_projects, read_studio_project, list_studio_sounds, read_studio_sound_recipe,
                     create_studio_project, update_studio_project, update_studio_track_effects):
        read_only = function in (list_studio_projects, read_studio_project, list_studio_sounds, read_studio_sound_recipe)
        server.add_tool(
            tool_errors(function),
            annotations=ToolAnnotations(
                title=function.__name__.replace("_", " ").title(),
                readOnlyHint=read_only, destructiveHint=function in (update_studio_project, update_studio_track_effects),
                idempotentHint=read_only, openWorldHint=False,
            ),
        )
    server.run(transport="stdio")


if __name__ == "__main__":
    main()
