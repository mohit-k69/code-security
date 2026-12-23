import React from 'react';

// Back-to-front layers of the "C": each one 1px deeper and darker, which gives the letter its edge
// when it turns. Styles and the turning animation are in index.css (.cody-c3d).
const DEPTH_LAYERS: Array<[number, string]> = [
  [9, '#41464d'], [8, '#4a4f56'], [7, '#53585f'], [6, '#5d6269'], [5, '#676c73'],
  [4, '#72777e'], [3, '#7d8289'], [2, '#898e95'], [1, '#969ba1'],
];

interface CodyLogo3DProps {
  /** Height of the letter in px; the name is sized to match. */
  size?: number;
}

/** Cody's header logo: a silver 3D "C" that slowly turns, with the name beside it, standing still. */
export function CodyLogo3D({ size = 40 }: CodyLogo3DProps) {
  return (
    <div className="flex items-center gap-2 select-none" role="img" aria-label="Cody">
      <span
        className="cody-logo3d"
        aria-hidden="true"
        style={{ width: Math.round(size * 0.75), height: Math.round(size * 1.05), fontSize: size }}
      >
        <span className="cody-c3d">
          {DEPTH_LAYERS.map(([depth, color]) => (
            <span key={depth} style={{ transform: `translateZ(-${depth}px)`, color }}>C</span>
          ))}
          <span className="cody-c3d-front">C</span>
        </span>
      </span>
      <span
        aria-hidden="true"
        className="font-bold tracking-tight text-gray-900"
        style={{ fontSize: Math.round(size * 0.53) }}
      >
        Cody
      </span>
    </div>
  );
}
