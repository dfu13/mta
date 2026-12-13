import { Briefcase, Dumbbell, GraduationCap, Home, MapPin } from 'lucide-react';
import type { DestinationIcon } from '../types';

interface DestinationIconGlyphProps {
  icon: DestinationIcon;
  size?: number;
}

export function DestinationIconGlyph({ icon, size = 15 }: DestinationIconGlyphProps) {
  switch (icon) {
    case 'home':
      return <Home size={size} />;
    case 'work':
      return <Briefcase size={size} />;
    case 'gym':
      return <Dumbbell size={size} />;
    case 'school':
      return <GraduationCap size={size} />;
    case 'pin':
    default:
      return <MapPin size={size} />;
  }
}
