import { getRouteStyle, isExpressRoute } from '../utils/transit';

interface RouteBulletProps {
  routeId: string;
  size?: 'sm' | 'md' | 'lg';
}

export function RouteBullet({ routeId, size = 'md' }: RouteBulletProps) {
  const style = getRouteStyle(routeId);
  const express = isExpressRoute(routeId);
  const isSir = style.label === 'SIR';

  return (
    <span
      className={`route-bullet ${size} ${express ? 'express' : ''} ${isSir ? 'sir' : ''}`}
      style={{ backgroundColor: style.bg, color: style.fg }}
      title={`${style.label}${express ? ' Express' : ''} Train`}
      aria-label={`${style.label} train`}
    >
      <span>{style.label}</span>
    </span>
  );
}
