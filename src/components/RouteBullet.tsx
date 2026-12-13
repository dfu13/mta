import { getRouteStyle, isExpressRoute } from '../utils/transit';

interface RouteBulletProps {
  routeId: string;
  size?: 'sm' | 'md' | 'lg';
}

export function RouteBullet({ routeId, size = 'md' }: RouteBulletProps) {
  const style = getRouteStyle(routeId);
  const express = isExpressRoute(routeId);
  const isSir = style.label === 'SIR';
  const isPath = routeId.startsWith('PATH');
  const isDualPath = routeId === 'PATH_BLU_YEL';

  const bgStyle = isDualPath
    ? {
        background: 'linear-gradient(135deg, #4D92FB 50%, #FF9900 50%)',
        color: '#FFFFFF',
      }
    : {
        backgroundColor: style.bg,
        color: style.fg,
      };

  return (
    <span
      className={`route-bullet ${size} ${express ? 'express' : ''} ${isSir ? 'sir' : ''} ${
        isPath ? 'path' : ''
      }`}
      style={bgStyle}
      title={isPath ? 'PATH Train' : `${style.label}${express ? ' Express' : ''} Train`}
      aria-label={isPath ? 'PATH train' : `${style.label} train`}
    >
      <span>{style.label}</span>
    </span>
  );
}
