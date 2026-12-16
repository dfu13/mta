import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  DoorOpen,
  Footprints,
  LocateFixed,
  MapPin,
  TrainFront,
} from 'lucide-react';
import type { LiveTrain, ParentStop, Station, StaticSubwayData, SubwayEntranceTuple } from '../types';
import type { LiveClientSnapshot } from '../services/mtaClient';
import {
  fetchExitStreetNames,
  type ActiveNavWalkPaths,
} from '../services/walkingClient';
import {
  computeRouteGuidance,
  type CarBoardingAdvice,
  type ExitCluster,
} from '../utils/carBoarding';
import {
  getInComplexTransferSeconds,
  getTransferSeconds,
  type DestinationOption,
  type RouteLeg,
} from '../utils/destinations';
import {
  formatClockTime,
  formatDistance,
  formatMinutesAway,
  haversineMiles,
  interpolateTrainPose,
  ROUTE_COLORS,
} from '../utils/transit';
import { RouteBullet } from './RouteBullet';
import type { UserLocation } from './SubwayMap';

interface RouteNavigationViewProps {
  option: DestinationOption;
  destStation: Station;
  destinationLabel?: string;
  allStationsById: Map<string, Station>;
  staticData?: StaticSubwayData | null;
  stopsById?: Record<string, ParentStop>;
  entrances?: SubwayEntranceTuple[];
  transferWalkSec?: Record<string, number>;
  walkPaths?: ActiveNavWalkPaths | null;
  liveData: LiveClientSnapshot | null;
  userLocation: UserLocation | null;
  nowMs: number;
  backLabel?: string;
  showViewOnMap?: boolean;
  isCollapsed?: boolean;
  canCollapse?: boolean;
  onToggleCollapse?: () => void;
  onBack?: () => void;
  onViewOnMap?: () => void;
  onClose?: () => void;
  onSelectStation: (stationId: string) => void;
  onTrackTrain: (train: LiveTrain) => void;
  onHighlightExit?: (exit: { lat: number; lon: number; label: string } | null) => void;
}

function TrainCarDiagram({
  advice,
  lineColor,
  textColor,
}: {
  advice: CarBoardingAdvice;
  lineColor: string;
  textColor: string;
}) {
  // Render cars left-to-right from Back (carCount) -> Front (1) so the train travels left -> right
  const cars = Array.from({ length: advice.carCount }, (_, i) => advice.carCount - i);

  return (
    <div className="nav-car-card" aria-label={`Board ${advice.label}, ${advice.carRangeLabel}`}>
      <div className="nav-car-head">
        <span className="nav-car-badge">
          Board <strong>{advice.section === 'any' ? 'Any car' : advice.label}</strong>
        </span>
        <span className="nav-car-range">{advice.carRangeLabel}</span>
      </div>

      <div className="nav-car-track" aria-hidden="true">
        <span className="nav-car-end-label">Back</span>
        <div className="nav-car-train">
          {cars.map((carNum) => {
            const active =
              carNum >= advice.highlightStart && carNum <= advice.highlightEnd;
            const isNose = carNum === 1;
            return (
              <span
                key={carNum}
                className={`nav-car-unit ${active ? 'active' : ''} ${isNose ? 'nose' : ''}`}
                style={
                  active
                    ? { backgroundColor: lineColor, borderColor: lineColor, color: textColor }
                    : undefined
                }
              />
            );
          })}
          <span className="nav-car-arrow" style={{ color: lineColor }}>
            &#9656;
          </span>
        </div>
        <span className="nav-car-end-label front">Front</span>
      </div>

      <div className="nav-car-reason">{advice.reason}</div>
    </div>
  );
}

export function RouteNavigationView({
  option,
  destStation,
  destinationLabel,
  allStationsById,
  staticData,
  stopsById,
  entrances,
  transferWalkSec,
  walkPaths,
  liveData,
  userLocation,
  nowMs,
  isCollapsed = false,
  canCollapse = false,
  onToggleCollapse,
  onSelectStation,
  onTrackTrain,
  onHighlightExit,
}: RouteNavigationViewProps) {
  const [expandedLegs, setExpandedLegs] = useState<Record<number, boolean>>({});
  const [selectedDestExitId, setSelectedDestExitId] = useState<string | null>(null);
  const [exitNames, setExitNames] = useState<Record<string, string>>({});
  const [boardedLeg, setBoardedLeg] = useState<{
    legIndex: number;
    source: 'manual' | 'auto';
  } | null>(null);

  const dismissedAutoLegsRef = useRef<Set<number>>(new Set());
  const gpsHistoryRef = useRef<
    Array<{ lat: number; lon: number; tsMs: number; accuracy: number }>
  >([]);
  const autoConfirmCountRef = useRef<Record<number, number>>({});

  useEffect(() => {
    setSelectedDestExitId(null);
    setBoardedLeg(null);
    dismissedAutoLegsRef.current.clear();
    gpsHistoryRef.current = [];
    autoConfirmCountRef.current = {};
  }, [option]);

  const toggleBoardedLeg = (legIdx: number) => {
    setBoardedLeg((prev) => {
      if (prev && prev.legIndex === legIdx) {
        dismissedAutoLegsRef.current.add(legIdx);
        return null;
      }
      dismissedAutoLegsRef.current.delete(legIdx);
      return { legIndex: legIdx, source: 'manual' };
    });
  };

  const guidance = useMemo(
    () =>
      computeRouteGuidance(
        option,
        destStation,
        userLocation,
        entrances,
        stopsById,
        allStationsById,
        staticData
      ),
    [option, destStation, userLocation, entrances, stopsById, allStationsById, staticData]
  );

  // Batch-resolve real NYC street intersection names via Valhalla /locate
  useEffect(() => {
    const pts: Array<{ id: string; lat: number; lon: number; fallback: string }> = [];
    const seen = new Set<string>();
    const addCluster = (c: ExitCluster | null | undefined) => {
      if (!c || seen.has(c.id)) return;
      seen.add(c.id);
      pts.push({ id: c.id, lat: c.lat, lon: c.lon, fallback: c.fallbackLabel });
    };

    addCluster(guidance.boardingEntrance);
    for (const lg of guidance.legs) {
      addCluster(lg.recommendedExit);
      for (const ex of lg.destinationExits.slice(0, 8)) {
        addCluster(ex);
      }
    }

    if (pts.length === 0) return;
    const controller = new AbortController();
    let cancelled = false;
    fetchExitStreetNames(pts, controller.signal).then((names) => {
      if (!cancelled && Object.keys(names).length > 0) {
        setExitNames((prev) => ({ ...prev, ...names }));
      }
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [guidance]);

  const getExitLabel = (c: ExitCluster | null | undefined): string => {
    if (!c) return '';
    return exitNames[c.id] || c.fallbackLabel;
  };

  // Deduplicate destination exits that resolve to the exact same normalized street intersection
  const lastLegIdx = option.legs.length - 1;
  const lastLegGuidance = guidance.legs[lastLegIdx];
  const dedupedDestExits = useMemo(() => {
    const raw = lastLegGuidance?.destinationExits ?? [];
    if (raw.length <= 1) return raw;
    const byKey = new Map<string, ExitCluster>();
    for (const ex of raw) {
      const resolved = exitNames[ex.id];
      const normKey = resolved
        ? resolved
            .split('&')
            .map((s) => s.trim().toLowerCase())
            .sort()
            .join('&')
        : ex.id;
      const existing = byKey.get(normKey);
      if (!existing) {
        byKey.set(normKey, ex);
      } else if (ex.hasElevator && !existing.hasElevator) {
        byKey.set(normKey, { ...existing, hasElevator: true });
      }
    }
    return Array.from(byKey.values()).slice(0, 6);
  }, [lastLegGuidance, exitNames]);

  const activeDestExit = useMemo(() => {
    if (dedupedDestExits.length === 0) return lastLegGuidance?.recommendedExit ?? null;
    if (selectedDestExitId) {
      const match = dedupedDestExits.find((e) => e.id === selectedDestExitId);
      if (match) return match;
    }
    return lastLegGuidance?.recommendedExit ?? dedupedDestExits[0] ?? null;
  }, [dedupedDestExits, selectedDestExitId, lastLegGuidance]);

  // Notify parent / map of the active highlighted street exit
  useEffect(() => {
    if (!onHighlightExit) return;
    if (activeDestExit) {
      onHighlightExit({
        lat: activeDestExit.lat,
        lon: activeDestExit.lon,
        label: exitNames[activeDestExit.id] || activeDestExit.fallbackLabel,
      });
    } else {
      onHighlightExit(null);
    }
    return () => onHighlightExit(null);
  }, [activeDestExit, exitNames, onHighlightExit]);

  const liveTrainByTripId = useMemo(() => {
    const map = new Map<string, LiveTrain>();
    for (const tr of liveData?.trains ?? []) {
      map.set(tr.tripId, tr);
    }
    return map;
  }, [liveData]);

  const legLiveTrains = useMemo(() => {
    const resolveForLeg = (leg: RouteLeg): LiveTrain | null => {
      const exact = liveTrainByTripId.get(leg.tripId);
      if (exact) return exact;
      if (leg.routeId.startsWith('PATH') && leg.timing !== 'scheduled' && liveData) {
        let best: LiveTrain | null = null;
        let bestDiff = 95;
        for (const tr of liveData.trains) {
          if (tr.routeId !== leg.routeId) continue;
          const stopMatch = tr.upcomingStops.find((s) => s.stationId === leg.fromStationId);
          if (!stopMatch) continue;
          const diff = Math.abs(stopMatch.arrivalTime - leg.departTime);
          if (diff <= bestDiff) {
            bestDiff = diff;
            best = tr;
          }
        }
        return best;
      }
      return null;
    };
    return option.legs.map(resolveForLeg);
  }, [option.legs, liveTrainByTripId, liveData]);

  // Auto-detect when the user's real GPS is moving along with one of the trip's live trains
  useEffect(() => {
    if (!userLocation || userLocation.simulated || !liveData || !staticData) return;
    const acc = userLocation.accuracy ?? 40;
    if (acc > 250) return;

    const now = Date.now();
    const hist = gpsHistoryRef.current;
    const prevSample = hist[hist.length - 1];
    const movedSinceLastM = prevSample
      ? haversineMiles(prevSample.lat, prevSample.lon, userLocation.lat, userLocation.lon) * 1609.344
      : Number.POSITIVE_INFINITY;

    if (!prevSample || now - prevSample.tsMs >= 3500 || movedSinceLastM >= 25) {
      hist.push({ lat: userLocation.lat, lon: userLocation.lon, tsMs: now, accuracy: acc });
      // Keep samples within the last 90 seconds
      while (hist.length > 0 && now - hist[0].tsMs > 90_000) {
        hist.shift();
      }
      if (hist.length > 10) hist.splice(0, hist.length - 10);
    }

    if (hist.length < 2) return;
    const latest = hist[hist.length - 1];
    // Pick an earlier sample at least 8 seconds before latest (preferring 12-35s window)
    let baseline = hist[0];
    for (let i = hist.length - 2; i >= 0; i--) {
      const dt = (latest.tsMs - hist[i].tsMs) / 1000;
      if (dt >= 8) {
        baseline = hist[i];
        if (dt >= 14) break;
      }
    }
    const dtSec = (latest.tsMs - baseline.tsMs) / 1000;
    if (dtSec < 8) return;

    const userMovedM =
      haversineMiles(baseline.lat, baseline.lon, latest.lat, latest.lon) * 1609.344;
    const userSpeedMps = userMovedM / dtSec;
    // Must be moving faster than typical walking speed (> ~7.2 mph) over >= 110m
    if (userMovedM < 110 || userSpeedMps < 3.2) return;

    const cosLat = Math.cos(((baseline.lat + latest.lat) * 0.5 * Math.PI) / 180);
    const dx = (latest.lon - baseline.lon) * cosLat;
    const dy = latest.lat - baseline.lat;
    const dLen = Math.hypot(dx, dy);
    if (dLen < 1e-7) return;
    const ux = dx / dLen;
    const uy = dy / dLen;

    const curSec = Math.floor(now / 1000);
    for (let legIdx = 0; legIdx < option.legs.length; legIdx++) {
      if (dismissedAutoLegsRef.current.has(legIdx)) continue;
      if (boardedLeg && boardedLeg.legIndex >= legIdx) continue;
      const leg = option.legs[legIdx];
      const tr = legLiveTrains[legIdx];
      if (!tr) continue;
      if (curSec < leg.departTime - 120 || curSec > leg.arriveTime + 240) continue;

      const pose = interpolateTrainPose(tr, curSec, staticData);
      const distToTrainM =
        haversineMiles(latest.lat, latest.lon, pose.coords[1], pose.coords[0]) * 1609.344;
      const maxTrainDistM = Math.max(280, acc * 1.5);

      const bearingRad = (pose.bearing * Math.PI) / 180;
      const tx = Math.sin(bearingRad);
      const ty = Math.cos(bearingRad);
      const headingDot = ux * tx + uy * ty;

      const toSt = allStationsById.get(leg.toStationId);
      const makingProgress = toSt
        ? haversineMiles(latest.lat, latest.lon, toSt.lat, toSt.lon) * 1609.344 <
          haversineMiles(baseline.lat, baseline.lon, toSt.lat, toSt.lon) * 1609.344 - 40
        : true;

      if (distToTrainM <= maxTrainDistM && headingDot >= 0.35 && makingProgress) {
        const nextCount = (autoConfirmCountRef.current[legIdx] ?? 0) + 1;
        autoConfirmCountRef.current[legIdx] = nextCount;
        const strongFix = userMovedM >= 220 && userSpeedMps >= 5.5 && distToTrainM <= 260;
        if (nextCount >= 2 || strongFix) {
          setBoardedLeg({ legIndex: legIdx, source: 'auto' });
          break;
        }
      } else {
        autoConfirmCountRef.current[legIdx] = 0;
      }
    }
  }, [userLocation, liveData, staticData, option.legs, legLiveTrains, allStationsById, boardedLeg]);

  // Refine walk durations & distances with exact street-grid Valhalla /route results once resolved
  const initialWalkSec = walkPaths?.initial?.durationSec ?? option.originWalkSec;
  const initialWalkMiles = walkPaths?.initial?.distanceMiles ?? option.originDistanceMiles;
  const initialWalkMin = Math.max(1, Math.round(initialWalkSec / 60));

  const lastLeg = option.legs[option.legs.length - 1];
  const hasFinalWalk = Boolean(option.alightStation && option.finalWalkMinutes);
  const finalWalkSec = hasFinalWalk
    ? walkPaths?.final?.durationSec ?? option.finalWalkSec ?? (option.finalWalkMinutes ?? 1) * 60
    : 0;
  const finalWalkMiles = hasFinalWalk
    ? walkPaths?.final?.distanceMiles ?? option.finalWalkMiles
    : undefined;
  const finalWalkMin = hasFinalWalk ? Math.max(1, Math.round(finalWalkSec / 60)) : 0;

  const nowSec = Math.floor(nowMs / 1000);

  // Compute live onboard progress whenever the user is riding a leg
  const onboardInfo = useMemo(() => {
    if (!boardedLeg) return null;
    const legIdx = boardedLeg.legIndex;
    const leg = option.legs[legIdx];
    if (!leg) return null;
    const tr = legLiveTrains[legIdx];
    const destStopIdx = tr
      ? tr.upcomingStops.findIndex((s) => s.stationId === leg.toStationId)
      : -1;
    const destStopEntry = destStopIdx >= 0 && tr ? tr.upcomingStops[destStopIdx] : null;
    const liveArriveSec = destStopEntry ? destStopEntry.arrivalTime : leg.arriveTime;

    let stopsRemaining = 0;
    let nextStopName: string | null = null;
    let passedStationIds = new Set<string>();
    let nextStopStationId: string | null = null;

    if (tr && destStopIdx >= 0) {
      stopsRemaining = destStopIdx + 1;
      const upcoming0 = tr.upcomingStops[0];
      nextStopName = upcoming0?.name ?? leg.toStationName;
      nextStopStationId = upcoming0?.stationId ?? null;
      const upcomingIds = new Set(tr.upcomingStops.map((s) => s.stationId));
      for (const st of leg.stops ?? []) {
        if (!upcomingIds.has(st.stationId)) {
          passedStationIds.add(st.stationId);
        }
      }
    } else if (leg.stops && leg.stops.length > 0) {
      const remaining = leg.stops.filter((s) => s.arrivalTime > nowSec - 15);
      stopsRemaining = remaining.length;
      nextStopName = remaining[0]?.stationName ?? leg.toStationName;
      nextStopStationId = remaining[0]?.stationId ?? null;
      for (const st of leg.stops) {
        if (st.arrivalTime <= nowSec - 15) {
          passedStationIds.add(st.stationId);
        }
      }
    } else {
      stopsRemaining = nowSec >= liveArriveSec ? 0 : Math.max(1, leg.stopCount);
      nextStopName = leg.toStationName;
    }

    const arrivedAtLegEnd =
      nowSec >= liveArriveSec + 15 ||
      (Boolean(tr) && destStopIdx === -1 && nowSec >= leg.departTime + 45);
    const minLeft = Math.max(0, Math.round((liveArriveSec - nowSec) / 60));
    const nextLeg = legIdx < option.legs.length - 1 ? option.legs[legIdx + 1] : null;

    return {
      legIdx,
      leg,
      train: tr,
      liveArriveSec,
      stopsRemaining,
      nextStopName,
      nextStopStationId,
      passedStationIds,
      arrivedAtLegEnd,
      minLeft,
      nextLeg,
      source: boardedLeg.source,
    };
  }, [boardedLeg, option.legs, legLiveTrains, nowSec]);

  const effectiveArriveTime = useMemo(() => {
    if (onboardInfo && onboardInfo.legIdx === lastLegIdx) {
      return hasFinalWalk ? onboardInfo.liveArriveSec + finalWalkSec : onboardInfo.liveArriveSec;
    }
    return hasFinalWalk ? lastLeg.arriveTime + finalWalkSec : option.arriveTime;
  }, [onboardInfo, lastLegIdx, hasFinalWalk, finalWalkSec, lastLeg.arriveTime, option.arriveTime]);

  const leaveInSec = option.departTime - initialWalkSec - nowSec;
  const totalWithWalkMin = Math.max(
    1,
    Math.round((initialWalkSec + Math.max(60, effectiveArriveTime - option.departTime)) / 60)
  );
  const transferCount = Math.max(0, option.legs.length - 1);

  let leaveTone: 'now' | 'upcoming' | 'hurry' | 'departed' | 'onboard';
  let leaveHeadline: string;
  let leaveDetail: string;
  let bannerBoardLegIdx: number | null = null;

  if (onboardInfo) {
    const routeLabel = ROUTE_COLORS[onboardInfo.leg.routeId]?.label ?? onboardInfo.leg.routeId;
    if (onboardInfo.arrivedAtLegEnd && onboardInfo.nextLeg) {
      const nextRouteLabel =
        ROUTE_COLORS[onboardInfo.nextLeg.routeId]?.label ?? onboardInfo.nextLeg.routeId;
      const nextDepMin = Math.round((onboardInfo.nextLeg.departTime - nowSec) / 60);
      if (onboardInfo.nextLeg.departTime < nowSec - 25) {
        leaveTone = 'departed';
        leaveHeadline = `Next ${nextRouteLabel} train may have departed`;
        leaveDetail = `Scheduled to leave ${onboardInfo.nextLeg.fromStationName} at ${formatClockTime(onboardInfo.nextLeg.departTime)}`;
      } else if (nextDepMin <= 2) {
        leaveTone = 'now';
        leaveHeadline = `Transfer to ${nextRouteLabel} train now`;
        leaveDetail = `Leaves ${onboardInfo.nextLeg.fromStationName} at ${formatClockTime(onboardInfo.nextLeg.departTime)}`;
      } else {
        leaveTone = 'upcoming';
        leaveHeadline = `Transfer to ${nextRouteLabel} · in ${nextDepMin} min`;
        leaveDetail = `At ${onboardInfo.nextLeg.fromStationName} (${formatClockTime(onboardInfo.nextLeg.departTime)})`;
      }
      bannerBoardLegIdx = onboardInfo.legIdx + 1;
    } else if (onboardInfo.arrivedAtLegEnd) {
      leaveTone = 'onboard';
      if (hasFinalWalk && option.alightStation) {
        leaveHeadline = `Exit at ${option.alightStation.name}`;
        leaveDetail = `Walk ${finalWalkMin} min to ${destStation.name}`;
      } else {
        leaveHeadline = `Arrived at ${destStation.name}`;
        leaveDetail = 'Exit the train here';
      }
    } else {
      leaveTone = 'onboard';
      const stopWord = onboardInfo.stopsRemaining === 1 ? 'stop' : 'stops';
      leaveHeadline =
        onboardInfo.stopsRemaining <= 1
          ? `Next stop: Exit at ${onboardInfo.leg.toStationName}`
          : `On the ${routeLabel} train · ${onboardInfo.stopsRemaining} ${stopWord} left`;
      const etaLabel =
        onboardInfo.minLeft <= 0 ? 'arriving now' : `in ${onboardInfo.minLeft} min`;
      leaveDetail =
        onboardInfo.nextStopName && onboardInfo.nextStopName !== onboardInfo.leg.toStationName
          ? `Next: ${onboardInfo.nextStopName} · Exit ${onboardInfo.leg.toStationName} ${formatClockTime(onboardInfo.liveArriveSec)} (${etaLabel})`
          : `Arrive ${onboardInfo.leg.toStationName} ${formatClockTime(onboardInfo.liveArriveSec)} (${etaLabel})`;
    }
  } else if (option.departTime < nowSec - 25) {
    leaveTone = 'departed';
    leaveHeadline = 'First train may have departed';
    leaveDetail = `Scheduled to leave ${option.originStation.name} at ${formatClockTime(option.departTime)}`;
    bannerBoardLegIdx = 0;
  } else if (leaveInSec > 90) {
    const leaveMin = Math.round(leaveInSec / 60);
    leaveTone = 'upcoming';
    leaveHeadline = `Leave in ${leaveMin} min`;
    leaveDetail = `${initialWalkMin} min walk to catch the ${formatClockTime(option.departTime)} train`;
    if (option.departTime - nowSec <= 240) bannerBoardLegIdx = 0;
  } else if (leaveInSec >= -45) {
    leaveTone = 'now';
    leaveHeadline = 'Leave now';
    leaveDetail = `${initialWalkMin} min walk to catch the ${formatClockTime(option.departTime)} train`;
    bannerBoardLegIdx = 0;
  } else {
    const depMin = Math.max(1, Math.round((option.departTime - nowSec) / 60));
    leaveTone = 'hurry';
    leaveHeadline = `Tight connection · leaves in ${depMin} min`;
    leaveDetail = `${initialWalkMin} min walk to ${option.originStation.name}`;
    bannerBoardLegIdx = 0;
  }

  const toggleStops = (idx: number) => {
    setExpandedLegs((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  if (isCollapsed) {
    return (
      <div
        className="nav-collapsed-bar"
        id="route-navigation-collapsed"
        role="button"
        tabIndex={0}
        onClick={onToggleCollapse}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggleCollapse?.();
          }
        }}
        aria-label="Expand step-by-step directions"
      >
        <div className="nav-collapsed-left">
          <div className="nav-collapsed-top">
            <div className="nav-collapsed-bullets">
              {option.legs.map((leg, idx) => (
                <span key={`${leg.tripId}-${idx}`} className="nav-chain-step">
                  {idx > 0 && <ChevronRight size={11} className="dest-itin-chevron" aria-hidden="true" />}
                  <RouteBullet routeId={leg.routeId} size="sm" />
                </span>
              ))}
            </div>
            <span className={`nav-collapsed-status tone-${leaveTone}`}>
              {leaveHeadline}
            </span>
          </div>
          <div className="nav-collapsed-sub">
            To {destStation.name} &middot; {option.connectionTiming ? '~Arrive' : 'Arrive'}{' '}
            {formatClockTime(effectiveArriveTime)}
          </div>
        </div>
        <span className="nav-collapsed-expand" aria-hidden="true">
          <ChevronUp size={16} />
        </span>
      </div>
    );
  }

  return (
    <div className="nav-view" id="route-navigation-view" aria-label="Step-by-step transit directions">
      {/* Trip Summary Hero (Back & Destination Name live in the unified top bar) */}
      <div className="nav-hero">
        <div className="nav-hero-top-row">
          <div>
            <div className="nav-hero-eyebrow">
              {destinationLabel ? `${destinationLabel} · Directions` : 'Step-by-step directions'}
            </div>
            <h2 className="nav-hero-title">To {destStation.name}</h2>
          </div>
          {canCollapse && onToggleCollapse && (
            <button
              type="button"
              id="btn-collapse-nav"
              className="nav-collapse-btn"
              onClick={onToggleCollapse}
              title="Minimize directions to view map"
              aria-label="Minimize directions to view map"
            >
              <ChevronDown size={16} />
            </button>
          )}
        </div>

        <div className="nav-hero-chain">
          <span className="nav-chain-walk" title={`${initialWalkMin} min walk to ${option.originStation.name}`}>
            <Footprints size={13} />
            <span>{initialWalkMin}m</span>
          </span>
          {option.legs.map((leg, idx) => (
            <span key={`${leg.tripId}-${idx}`} className="nav-chain-step">
              <ChevronRight size={12} className="dest-itin-chevron" aria-hidden="true" />
              <RouteBullet routeId={leg.routeId} size="sm" />
            </span>
          ))}
          {option.alightStation && hasFinalWalk && (
            <span className="nav-chain-step">
              <ChevronRight size={12} className="dest-itin-chevron" aria-hidden="true" />
              <span
                className="nav-chain-walk"
                title={`${finalWalkMin} min walk from ${option.alightStation.name} to ${destStation.name}`}
              >
                <Footprints size={13} />
                <span>{finalWalkMin}m</span>
              </span>
            </span>
          )}
        </div>

        <div className="nav-hero-metrics">
          <span className="nav-metric-pill strong">
            <Clock size={12} />
            <span>
              {onboardInfo && !onboardInfo.arrivedAtLegEnd
                ? `${Math.max(1, Math.round((effectiveArriveTime - nowSec) / 60))} min left`
                : `${option.connectionTiming ? '~' : ''}${totalWithWalkMin} min total`}
            </span>
          </span>
          <span className="nav-metric-pill">
            {option.connectionTiming && !onboardInfo ? '~Arrive' : 'Arrive'}{' '}
            {formatClockTime(effectiveArriveTime)}
          </span>
          <span className="nav-metric-pill">
            {transferCount === 0
              ? 'Direct'
              : transferCount === 1
                ? '1 transfer'
                : `${transferCount} transfers`}
          </span>
        </div>

        <div className={`nav-leave-banner tone-${leaveTone}`}>
          <span className="nav-leave-dot" aria-hidden="true" />
          <div className="nav-leave-copy">
            <div className="nav-leave-head">
              <span>{leaveHeadline}</span>
              {onboardInfo && onboardInfo.source === 'auto' && !onboardInfo.arrivedAtLegEnd && (
                <span className="nav-auto-badge">Auto-detected</span>
              )}
            </div>
            <div className="nav-leave-sub">{leaveDetail}</div>
            {(bannerBoardLegIdx !== null || (onboardInfo && !onboardInfo.arrivedAtLegEnd)) && (
              <div className="nav-banner-actions">
                {bannerBoardLegIdx !== null && (
                  <button
                    type="button"
                    id="btn-banner-on-train"
                    className="nav-banner-action-btn primary"
                    onClick={() => toggleBoardedLeg(bannerBoardLegIdx!)}
                  >
                    <TrainFront size={12} />
                    <span>I&rsquo;m on this train</span>
                  </button>
                )}
                {onboardInfo && !onboardInfo.arrivedAtLegEnd && onboardInfo.train && (
                  <button
                    type="button"
                    className="nav-banner-action-btn"
                    onClick={() => onTrackTrain(onboardInfo.train!)}
                  >
                    <LocateFixed size={12} />
                    <span>Show on map</span>
                  </button>
                )}
                {onboardInfo && !onboardInfo.arrivedAtLegEnd && (
                  <button
                    type="button"
                    className="nav-banner-action-btn ghost"
                    onClick={() => toggleBoardedLeg(onboardInfo.legIdx)}
                  >
                    <span>Not on board</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Turn-by-Turn Vertical Timeline */}
      <div className="nav-body">
        <ol className="nav-timeline">
          {/* Step 1: Walk to Origin Station */}
          <li className={`nav-step nav-step-walk ${boardedLeg !== null ? 'is-completed' : ''}`}>
            <div className="nav-rail-col" aria-hidden="true">
              <span className="nav-node nav-node-walk">
                {boardedLeg !== null ? <Check size={11} /> : <Footprints size={12} />}
              </span>
              <span className="nav-line nav-line-dashed" />
            </div>
            <div className="nav-step-content">
              <div className="nav-step-header">
                <span className="nav-step-title">
                  Walk to{' '}
                  <button
                    type="button"
                    className="nav-station-link"
                    onClick={() => onSelectStation(option.originStation.id)}
                  >
                    {option.originStation.name}
                  </button>
                </span>
                <span className="nav-step-time">
                  {boardedLeg !== null ? 'Done' : `${initialWalkMin} min`}
                </span>
              </div>
              <div className="nav-step-meta">
                {userLocation?.simulated ? 'From Midtown preview' : 'From your location'} &middot;{' '}
                {formatDistance(initialWalkMiles, initialWalkSec)}
              </div>
              {guidance.boardingEntrance && (
                <div className="nav-exit-hint">
                  <DoorOpen size={12} />
                  <span>
                    Enter via <strong>{getExitLabel(guidance.boardingEntrance)}</strong>
                  </span>
                  {guidance.boardingEntrance.hasElevator && (
                    <span className="nav-ada-tag">ADA</span>
                  )}
                </div>
              )}
            </div>
          </li>

          {/* Transit Legs + Transfers */}
          {option.legs.map((leg, legIdx) => {
            const routeMeta = ROUTE_COLORS[leg.routeId];
            const lineColor = routeMeta?.bg ?? '#111318';
            const lineFg = routeMeta?.fg ?? '#ffffff';
            const legEta = formatMinutesAway(leg.departTime, nowMs, leg.timing);
            const rideMin = Math.max(1, Math.round((leg.arriveTime - leg.departTime) / 60));
            const intermediateStops =
              leg.stops && leg.stops.length > 2 ? leg.stops.slice(1, -1) : [];
            const isExpanded = Boolean(expandedLegs[legIdx]);
            const liveTrain = legLiveTrains[legIdx];
            const isBoardedHere = boardedLeg?.legIndex === legIdx;
            const isLegCompleted =
              (boardedLeg !== null && boardedLeg.legIndex > legIdx) ||
              Boolean(isBoardedHere && onboardInfo?.arrivedAtLegEnd);
            const nextLeg = legIdx < option.legs.length - 1 ? option.legs[legIdx + 1] : null;
            const fromStationObj = allStationsById.get(leg.toStationId);
            const toNextStationObj = nextLeg ? allStationsById.get(nextLeg.fromStationId) : undefined;
            const isSameStationTransfer =
              nextLeg !== null && leg.toStationId === nextLeg.fromStationId;
            const isFreeUnderground =
              nextLeg !== null &&
              (isSameStationTransfer ||
                Boolean(fromStationObj?.inSystemTransfers?.includes(nextLeg.fromStationId)));
            const transferGapSec = nextLeg
              ? Math.max(0, nextLeg.departTime - leg.arriveTime)
              : 0;
            const routedXferWalk = walkPaths?.transfers[legIdx];
            const transferWalkSecEst = nextLeg
              ? isSameStationTransfer
                ? getInComplexTransferSeconds(
                    leg.toParentStopId,
                    nextLeg.fromParentStopId,
                    stopsById
                  )
                : routedXferWalk
                  ? routedXferWalk.durationSec
                  : getTransferSeconds(fromStationObj, toNextStationObj, transferWalkSec)
              : 0;
            const transferWalkMin = nextLeg ? Math.max(1, Math.round(transferWalkSecEst / 60)) : 0;
            const waitAfterWalkMin = nextLeg
              ? Math.max(0, Math.round((transferGapSec - transferWalkSecEst) / 60))
              : 0;
            const transferTimingText =
              waitAfterWalkMin > 0
                ? `~${transferWalkMin} min walk + ~${waitAfterWalkMin} min wait`
                : `~${transferWalkMin} min walk + <1 min wait`;

            const legGuidance = guidance.legs[legIdx];
            const isLastLeg = legIdx === lastLegIdx;
            let effectiveBoarding: CarBoardingAdvice | null = legGuidance?.boarding ?? null;

            if (isLastLeg && activeDestExit) {
              const exitLabel = getExitLabel(activeDestExit);
              if (!hasFinalWalk && activeDestExit.boarding) {
                effectiveBoarding = {
                  ...activeDestExit.boarding,
                  reason: `Best for ${exitLabel} exit`,
                };
              } else if (hasFinalWalk && effectiveBoarding) {
                effectiveBoarding = {
                  ...effectiveBoarding,
                  reason: `Best for ${exitLabel} exit toward ${destStation.name}`,
                };
              }
            } else if (!isLastLeg && legGuidance?.recommendedExit && effectiveBoarding) {
              const xferExitLabel = getExitLabel(legGuidance.recommendedExit);
              effectiveBoarding = {
                ...effectiveBoarding,
                reason: `Best for ${xferExitLabel} exit toward ${nextLeg?.fromStationName ?? ''}`,
              };
            }

            return (
              <li key={`${leg.tripId}-${legIdx}`} className="nav-leg-group">
                {/* Board + Ride Segment */}
                <div className={`nav-step nav-step-ride ${isLegCompleted ? 'is-completed' : ''}`}>
                  <div className="nav-rail-col" aria-hidden="true">
                    <span
                      className={`nav-node nav-node-board ${isBoardedHere && !isLegCompleted ? 'is-onboard' : ''}`}
                      style={{ borderColor: lineColor }}
                    />
                    <span
                      className="nav-line nav-line-solid"
                      style={{ backgroundColor: lineColor }}
                    />
                  </div>
                  <div className="nav-step-content">
                    <div className="nav-step-header">
                      <div className="nav-board-title">
                        <RouteBullet routeId={leg.routeId} size="sm" />
                        <span className="nav-step-title">
                          {isBoardedHere && !isLegCompleted
                            ? `Riding toward ${leg.headsign}`
                            : `Board toward ${leg.headsign}`}
                        </span>
                      </div>
                      <span className="nav-step-time">{formatClockTime(leg.departTime)}</span>
                    </div>

                    <div className="nav-board-subrow">
                      <span className="nav-step-meta">
                        {isBoardedHere && !isLegCompleted ? 'Boarded at ' : 'at '}
                        <button
                          type="button"
                          className="nav-station-link"
                          onClick={() => onSelectStation(leg.fromStationId)}
                        >
                          {leg.fromStationName}
                        </button>
                      </span>
                      <span
                        className={`nav-countdown-pill ${
                          isBoardedHere && !isLegCompleted
                            ? 'onboard'
                            : isLegCompleted
                              ? 'non-live'
                              : leg.timing
                                ? 'non-live'
                                : legEta.imminent
                                  ? 'imminent'
                                  : ''
                        }`}
                      >
                        {isBoardedHere && !isLegCompleted
                          ? 'On board'
                          : isLegCompleted
                            ? 'Completed'
                            : leg.timing === 'scheduled'
                              ? 'Scheduled'
                              : leg.timing === 'estimated'
                                ? 'Est.'
                                : legEta.text}
                      </span>
                    </div>

                    {effectiveBoarding && !isLegCompleted && (
                      <TrainCarDiagram
                        advice={effectiveBoarding}
                        lineColor={lineColor}
                        textColor={lineFg}
                      />
                    )}

                    <div className="nav-ride-controls">
                      {intermediateStops.length > 0 ? (
                        <button
                          type="button"
                          className="nav-stops-toggle"
                          onClick={() => toggleStops(legIdx)}
                          aria-expanded={isExpanded}
                        >
                          <span>
                            {isBoardedHere && !isLegCompleted && onboardInfo
                              ? `${onboardInfo.stopsRemaining} ${onboardInfo.stopsRemaining === 1 ? 'stop' : 'stops'} left`
                              : `Ride ${rideMin} min · ${leg.stopCount === 1 ? '1 stop' : `${leg.stopCount} stops`}`}
                          </span>
                          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </button>
                      ) : (
                        <span className="nav-stops-static">
                          Ride {rideMin} min &middot;{' '}
                          {leg.stopCount === 1 ? '1 stop' : `${leg.stopCount} stops`}
                        </span>
                      )}

                      <div className="nav-ride-btn-group">
                        <button
                          type="button"
                          className={`nav-onboard-btn ${isBoardedHere ? 'active' : ''}`}
                          onClick={() => toggleBoardedLeg(legIdx)}
                          aria-pressed={isBoardedHere}
                          title={
                            isBoardedHere
                              ? 'Unmark that you are on this train'
                              : 'Mark that you boarded this train to track live progress'
                          }
                        >
                          {isBoardedHere ? <Check size={12} /> : <TrainFront size={12} />}
                          <span>{isBoardedHere ? 'On board' : "I'm on this train"}</span>
                        </button>

                        {liveTrain && (
                          <button
                            type="button"
                            className="nav-track-btn"
                            onClick={() => onTrackTrain(liveTrain)}
                            title="Show this live train on the map"
                          >
                            <LocateFixed size={12} />
                            <span>Track train</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {isExpanded && intermediateStops.length > 0 && (
                      <ul className="nav-intermediate-list">
                        {intermediateStops.map((st, sIdx) => {
                          const isPassed = Boolean(
                            isBoardedHere && onboardInfo?.passedStationIds.has(st.stationId)
                          );
                          const isNext = Boolean(
                            isBoardedHere &&
                              !isPassed &&
                              onboardInfo?.nextStopStationId === st.stationId
                          );
                          return (
                            <li
                              key={`${st.stationId}-${sIdx}`}
                              className={`nav-intermediate-row ${isPassed ? 'is-passed' : ''} ${
                                isNext ? 'is-next' : ''
                              }`}
                            >
                              <span
                                className="nav-intermediate-dot"
                                style={{
                                  borderColor: lineColor,
                                  backgroundColor: isNext ? lineColor : undefined,
                                }}
                                aria-hidden="true"
                              />
                              <button
                                type="button"
                                className="nav-intermediate-name"
                                onClick={() => onSelectStation(st.stationId)}
                              >
                                {st.stationName}
                                {isNext && <span className="nav-next-stop-tag">Next</span>}
                              </button>
                              <span className="nav-intermediate-time">
                                {formatClockTime(st.arrivalTime)}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>

                {/* Exit Segment (if followed by transfer, show exit + transfer step; otherwise combine cleanly into Arrive) */}
                {nextLeg ? (
                  <>
                    <div className="nav-step nav-step-exit">
                      <div className="nav-rail-col" aria-hidden="true">
                        <span
                          className="nav-node nav-node-exit"
                          style={{ borderColor: lineColor }}
                        />
                        <span className="nav-line nav-line-dashed" />
                      </div>
                      <div className="nav-step-content">
                        <div className="nav-step-header">
                          <span className="nav-step-title">
                            Exit at{' '}
                            <button
                              type="button"
                              className="nav-station-link"
                              onClick={() => onSelectStation(leg.toStationId)}
                            >
                              {leg.toStationName}
                            </button>
                          </span>
                          <span className="nav-step-time">{formatClockTime(leg.arriveTime)}</span>
                        </div>

                        {legGuidance?.recommendedExit && (
                          <div className="nav-exit-hint">
                            <DoorOpen size={12} />
                            <span>
                              Take exit:{' '}
                              <strong>{getExitLabel(legGuidance.recommendedExit)}</strong>
                            </span>
                            {legGuidance.recommendedExit.hasElevator && (
                              <span className="nav-ada-tag">ADA</span>
                            )}
                          </div>
                        )}

                        <div className="nav-transfer-card">
                          <span className="nav-transfer-icon" aria-hidden="true">
                            {isFreeUnderground ? (
                              <ArrowLeftRight size={13} />
                            ) : (
                              <Footprints size={13} />
                            )}
                          </span>
                          <div className="nav-transfer-copy">
                            <div className="nav-transfer-title">
                              {isSameStationTransfer
                                ? `Transfer to ${nextLeg.routeId.startsWith('PATH') ? 'PATH' : nextLeg.routeId} train`
                                : `Walk to ${nextLeg.fromStationName}`}
                            </div>
                            <div className="nav-transfer-sub">
                              {transferTimingText} &middot;{' '}
                              {isFreeUnderground ? 'Free underground transfer' : 'Out-of-system'}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </>
                ) : option.alightStation && hasFinalWalk ? (
                  <>
                    <div className="nav-step nav-step-exit">
                      <div className="nav-rail-col" aria-hidden="true">
                        <span
                          className="nav-node nav-node-exit"
                          style={{ borderColor: lineColor }}
                        />
                        <span className="nav-line nav-line-dashed" />
                      </div>
                      <div className="nav-step-content">
                        <div className="nav-step-header">
                          <span className="nav-step-title">
                            Exit at{' '}
                            <button
                              type="button"
                              className="nav-station-link"
                              onClick={() => onSelectStation(option.alightStation!.id)}
                            >
                              {option.alightStation.name}
                            </button>
                          </span>
                          <span className="nav-step-time">{formatClockTime(leg.arriveTime)}</span>
                        </div>

                        {activeDestExit && (
                          <div className="nav-exit-hint">
                            <DoorOpen size={12} />
                            <span>
                              Take exit: <strong>{getExitLabel(activeDestExit)}</strong>
                            </span>
                            {activeDestExit.hasElevator && (
                              <span className="nav-ada-tag">ADA</span>
                            )}
                          </div>
                        )}

                        <div className="nav-transfer-card">
                          <span className="nav-transfer-icon" aria-hidden="true">
                            <Footprints size={13} />
                          </span>
                          <div className="nav-transfer-copy">
                            <div className="nav-transfer-title">
                              Walk to {destStation.name}
                            </div>
                            <div className="nav-transfer-sub">
                              {walkPaths?.final ? '' : '~'}
                              {finalWalkMin} min walk
                              {finalWalkMiles !== undefined
                                ? ` · ${formatDistance(finalWalkMiles, finalWalkSec)}`
                                : ''}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="nav-step nav-step-arrive">
                      <div className="nav-rail-col" aria-hidden="true">
                        <span className="nav-node nav-node-arrive">
                          <MapPin size={12} />
                        </span>
                      </div>
                      <div className="nav-step-content">
                        <div className="nav-step-header">
                          <span className="nav-step-title">
                            Arrive at{' '}
                            <button
                              type="button"
                              className="nav-station-link"
                              onClick={() => onSelectStation(destStation.id)}
                            >
                              {destStation.name}
                            </button>
                          </span>
                          <span className="nav-step-time strong">
                            {formatClockTime(effectiveArriveTime)}
                          </span>
                        </div>
                        <div className="nav-step-meta">
                          {destStation.borough} &middot; Destination reached
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="nav-step nav-step-arrive">
                    <div className="nav-rail-col" aria-hidden="true">
                      <span className="nav-node nav-node-arrive">
                        <MapPin size={12} />
                      </span>
                    </div>
                    <div className="nav-step-content">
                      <div className="nav-step-header">
                        <span className="nav-step-title">
                          Arrive at{' '}
                          <button
                            type="button"
                            className="nav-station-link"
                            onClick={() => onSelectStation(destStation.id)}
                          >
                            {destStation.name}
                          </button>
                        </span>
                        <span className="nav-step-time strong">
                          {formatClockTime(effectiveArriveTime)}
                        </span>
                      </div>
                      <div className="nav-step-meta">
                        {destStation.borough} &middot; Exit train here
                      </div>

                      {dedupedDestExits.length > 0 && (
                        <div className="nav-exits-picker" aria-label="Choose your street exit">
                          <div className="nav-exits-picker-label">
                            <DoorOpen size={12} />
                            <span>
                              {dedupedDestExits.length > 1
                                ? 'Choose exit (updates car position):'
                                : 'Street exit:'}
                            </span>
                          </div>
                          <div className="nav-exits-list">
                            {dedupedDestExits.map((ex) => {
                              const isSelected = activeDestExit?.id === ex.id;
                              const posLabel =
                                ex.boarding?.section === 'front'
                                  ? 'Front'
                                  : ex.boarding?.section === 'back'
                                    ? 'Back'
                                    : 'Middle';
                              return (
                                <button
                                  key={ex.id}
                                  type="button"
                                  className={`nav-exit-chip ${isSelected ? 'selected' : ''}`}
                                  onClick={() => setSelectedDestExitId(ex.id)}
                                  aria-pressed={isSelected}
                                >
                                  <span className="nav-exit-chip-name">{getExitLabel(ex)}</span>
                                  <span className="nav-exit-chip-meta">
                                    <span className="nav-exit-pos-tag">{posLabel}</span>
                                    {ex.hasElevator && <span className="nav-ada-tag">ADA</span>}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
