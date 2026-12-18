"""Optional stdio companion for arranging projects with an agent."""

from functools import wraps
from typing import Literal

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import ConfigDict, with_config
from typing_extensions import NotRequired, TypedDict

from studio import (
    ProjectConflict, ResonatorRoot, ResonatorChord, create_project, list_projects, list_sounds, read_project,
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
    beat: float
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
    loopBars: int
    starts: list[int]
    gainDb: float
    pan: float
    cutoff: float
    offset: float
    reverse: bool
    muted: bool
    fx: NotRequired[TrackEffects]


def list_studio_sounds() -> dict[str, object]:
    """List local WAV paths. hasRecipe identifies a recipe. Optional voidCurves describe movements already rendered in the recording, in source seconds. Studio automation is stored separately in track.fx.automation, in song beats."""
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


def create_studio_project(title: str, bpm: float, bars: float, tracks: list[Track]) -> dict[str, object]:
    """Compose an editable arrangement. starts are zero-based bar positions divisible by loopBars. WAV paths are relative to the Antipode workspace. cutoff is in Hz; offset is in seconds."""
    return create_project(dict(title=title, bpm=bpm, bars=bars, tracks=tracks))


def update_studio_project(project_id: str, revision: int, title: str, bpm: float, bars: float, tracks: list[Track]) -> dict[str, object]:
    """Replace a complete arrangement at its current revision. Include each track's fx to keep it. For effects alone, use update_studio_track_effects."""
    return update_project(project_id, dict(revision=revision, title=title, bpm=bpm, bars=bars, tracks=tracks))


def update_studio_track_effects(project_id: str, revision: int, track_id: str, fx: TrackEffects) -> dict[str, object]:
    """Patch one track at its current project revision. Volume is 0..1 (default 1, post-fader song-timeline gain multiplier for fades, swells and dips). Pitch is -12..12 semitones. Delay, space, phaser, filter, freeze, cloud, resonator, flanger and dub use 0..1 (default 0). cloud stretches the track into a continuous granular cloud; cloudSize (0.015..0.5 s), cloudDensity (2..48 grains/s), cloudSpray (0..1) and cloudJitter (0..12 semitones) shape its grains. Set resonatorRoot and resonatorChord to retune the resonator (default D minor). dub sends audio into a filtered tempo-synced stereo echo. delayBeats is 0.25, 0.5, 0.75, 1, 1.5 or 2. Feedback is 0..0.85.

    An automation lane is replaced only when supplied. Send [] to clear it. Points use absolute quarter-note beats from the start of the song (0..1024, 4 per bar, seconds * BPM / 60). Values ramp linearly from the base setting at beat 0, unless a beat-0 point overrides it, then hold after the final point.
    Example volume fade-in and fade-out: {"automation":{"volume":[{"beat":0,"value":0},{"beat":16,"value":1},{"beat":112,"value":1},{"beat":128,"value":0}]}}.
    Example pitch rise and fall: {"automation":{"pitch":[{"beat":0,"value":0},{"beat":8,"value":5},{"beat":16,"value":0}]}}.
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
            "Use 40–200 BPM, 1–256 bars in 4/4 (a song may end on any whole beat), and at most 24 tracks. "
            "Each track requires: id (unique alphanumeric with optional - or _), name, "
            "source ({kind:'wav', path:'relative.wav'} in the Antipode workspace or {kind:'recipe', recipe:{duration,layers,...}}), "
            "loopBars (whole bars, 1–256), starts (zero-based bar indexes divisible by loopBars), "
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
                readOnlyHint=read_only, destructiveHint=function in (update_studio_project, update_studio_track_effects),
                idempotentHint=read_only, openWorldHint=False,
            ),
        )
    server.run(transport="stdio")


if __name__ == "__main__":
    main()
