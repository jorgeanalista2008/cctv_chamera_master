from dataclasses import dataclass

from .geometry import point_in_polygon, segments_intersect


@dataclass
class LaneObservation:
    lane: str | None
    point: tuple
    timestamp: float
    frame: int


@dataclass
class LaneTrack:
    confirmed: LaneObservation | None = None
    candidate: LaneObservation | None = None
    samples: int = 0
    seen: float = 0


class LaneTracker:
    def __init__(self, lanes, rules):
        self.lanes = lanes
        self.rules = rules
        self.tracks = {}
        self.names = {lane['id']: lane['name'] for lane in lanes}

    def observe(self, track, point, timestamp, frame):
        inside = [lane['id'] for lane in self.lanes if point_in_polygon(point, lane['points'])]
        lane = inside[0] if len(inside) == 1 else None
        state = self.tracks.setdefault(track, LaneTrack())
        if timestamp - state.seen > 2.0:
            state.confirmed = state.candidate = None
            state.samples = 0
        state.seen = timestamp
        observed = LaneObservation(lane, point, timestamp, frame)
        previous = state.confirmed
        if previous and lane == previous.lane:
            state.confirmed = observed
            state.candidate = None
            state.samples = 0
            return None
        if lane is None:
            state.candidate = None
            state.samples = 0
            if previous and timestamp - previous.timestamp > 1.5:
                state.confirmed = None
            return None
        if not state.candidate or state.candidate.lane != lane:
            state.candidate = observed
            state.samples = 1
            return None

        state.samples += 1
        if state.samples < 3:
            return None
        first = state.candidate
        state.confirmed = observed
        state.candidate = None
        state.samples = 0
        if not previous or first.timestamp - previous.timestamp > 1.5:
            return None
        restricted = any(
            rule['fromLane'] == previous.lane and rule['toLane'] == lane
            and segments_intersect(previous.point, first.point, *rule['segment'])
            for rule in self.rules
        )
        return previous, first, restricted

    def prune(self, timestamp):
        self.tracks = {track: state for track, state in self.tracks.items() if timestamp - state.seen <= 10}
