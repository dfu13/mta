import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  DoorOpen,
  Footprints,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  X,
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
  backLabel: string;
  showViewOnMap?: boolean;
  onBack: () => void;
  onViewOnMap?: () => void;
  onClose: () => void;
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
  backLabel,
  showViewOnMap,
  onBack,
  onViewOnMap,
  onClose,
  onSelectStation,
  onTrackTrain,
  onHighlightExit,
}: RouteNavigationViewProps) {
  const [expandedLegs, setExpandedLegs] = useState<Record<number, boolean>>({});
  const [selectedDestExitId, setSelectedDestExitId] = useState<string | null>(null);
  const [exitNames, setExitNames] = useState<Record<string, string>>({});

  useEffect(() => {
    setSelectedDestExitId(null);
  }, [option]);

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

  const findLiveTrainForLeg = (leg: RouteLeg): LiveTrain | null => {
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
  const effectiveArriveTime = hasFinalWalk
    ? lastLeg.arriveTime + finalWalkSec
    : option.arriveTime;

  const nowSec = Math.floor(nowMs / 1000);
  const leaveInSec = option.departTime - initialWalkSec - nowSec;
  const totalWithWalkMin = Math.max(
    1,
    Math.round((initialWalkSec + Math.max(60, effectiveArriveTime - option.departTime)) / 60)
  );
  const transferCount = Math.max(0, option.legs.length - 1);

  let leaveTone: 'now' | 'upcoming' | 'hurry' | 'departed';
  let leaveHeadline: string;
  let leaveDetail: string;

  if (option.departTime < nowSec - 25) {
    leaveTone = 'departed';
    leaveHeadline = 'First train may have departed';
    leaveDetail = `Scheduled to leave ${option.originStation.name} at ${formatClockTime(option.departTime)}`;
  } else if (leaveInSec > 90) {
    const leaveMin = Math.round(leaveInSec / 60);
    leaveTone = 'upcoming';
    leaveHeadline = `Leave in ${leaveMin} min`;
    leaveDetail = `${initialWalkMin} min walk to catch the ${formatClockTime(option.departTime)} train`;
  } else if (leaveInSec >= -45) {
    leaveTone = 'now';
    leaveHeadline = 'Leave now';
    leaveDetail = `${initialWalkMin} min walk to catch the ${formatClockTime(option.departTime)} train`;
  } else {
    const depMin = Math.max(1, Math.round((option.departTime - nowSec) / 60));
    leaveTone = 'hurry';
    leaveHeadline = `Tight connection · leaves in ${depMin} min`;
    leaveDetail = `${initialWalkMin} min walk to ${option.originStation.name}`;
  }

  const toggleStops = (idx: number) => {
    setExpandedLegs((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  return (
    <div className="nav-view" id="route-navigation-view" aria-label="Step-by-step transit directions">
      {/* Top Bar */}
      <div className="stop-view-topbar">
        <button
          id="btn-nav-back"
          type="button"
          className="back-btn"
          onClick={onBack}
        >
          <ArrowLeft size={15} />
          <span>{backLabel}</span>
        </button>

        <div className="header-actions">
          {showViewOnMap && onViewOnMap && (
            <button
              id="btn-nav-view-on-map"
              type="button"
              className="view-map-btn"
              onClick={onViewOnMap}
              title="View highlighted route on map"
            >
              <MapIcon size={14} />
              <span>Map</span>
            </button>
          )}
          <button
            id="btn-nav-close"
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close directions"
            title="Close directions"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Trip Summary Hero */}
      <div className="nav-hero">
        <div className="nav-hero-eyebrow">
          {destinationLabel ? `${destinationLabel} · Directions` : 'Step-by-step directions'}
        </div>
        <h2 className="nav-hero-title">To {destStation.name}</h2>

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
              {option.connectionTiming ? '~' : ''}
              {totalWithWalkMin} min total
            </span>
          </span>
          <span className="nav-metric-pill">
            {option.connectionTiming ? '~Arrive' : 'Arrive'} {formatClockTime(effectiveArriveTime)}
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
            <div className="nav-leave-head">{leaveHeadline}</div>
            <div className="nav-leave-sub">{leaveDetail}</div>
          </div>
        </div>
      </div>

      {/* Turn-by-Turn Vertical Timeline */}
      <div className="nav-body">
        <ol className="nav-timeline">
          {/* Step 1: Walk to Origin Station */}
          <li className="nav-step nav-step-walk">
            <div className="nav-rail-col" aria-hidden="true">
              <span className="nav-node nav-node-walk">
                <Footprints size={12} />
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
                <span className="nav-step-time">{initialWalkMin} min</span>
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
            const liveTrain = findLiveTrainForLeg(leg);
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
                <div className="nav-step nav-step-ride">
                  <div className="nav-rail-col" aria-hidden="true">
                    <span
                      className="nav-node nav-node-board"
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
                          Board toward {leg.headsign}
                        </span>
                      </div>
                      <span className="nav-step-time">{formatClockTime(leg.departTime)}</span>
                    </div>

                    <div className="nav-board-subrow">
                      <span className="nav-step-meta">
                        at{' '}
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
                          leg.timing ? 'non-live' : legEta.imminent ? 'imminent' : ''
                        }`}
                      >
                        {leg.timing === 'scheduled'
                          ? 'Scheduled'
                          : leg.timing === 'estimated'
                            ? 'Est.'
                            : legEta.text}
                      </span>
                    </div>

                    {effectiveBoarding && (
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
                            Ride {rideMin} min &middot;{' '}
                            {leg.stopCount === 1 ? '1 stop' : `${leg.stopCount} stops`}
                          </span>
                          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </button>
                      ) : (
                        <span className="nav-stops-static">
                          Ride {rideMin} min &middot;{' '}
                          {leg.stopCount === 1 ? '1 stop' : `${leg.stopCount} stops`}
                        </span>
                      )}

                      {liveTrain && (
                        <button
                          type="button"
                          className="nav-track-btn"
                          onClick={() => onTrackTrain(liveTrain)}
                          title="Locate this live train on the map"
                        >
                          <LocateFixed size={12} />
                          <span>Track train</span>
                        </button>
                      )}
                    </div>

                    {isExpanded && intermediateStops.length > 0 && (
                      <ul className="nav-intermediate-list">
                        {intermediateStops.map((st, sIdx) => (
                          <li key={`${st.stationId}-${sIdx}`} className="nav-intermediate-row">
                            <span
                              className="nav-intermediate-dot"
                              style={{ borderColor: lineColor }}
                              aria-hidden="true"
                            />
                            <button
                              type="button"
                              className="nav-intermediate-name"
                              onClick={() => onSelectStation(st.stationId)}
                            >
                              {st.stationName}
                            </button>
                            <span className="nav-intermediate-time">
                              {formatClockTime(st.arrivalTime)}
                            </span>
                          </li>
                        ))}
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
