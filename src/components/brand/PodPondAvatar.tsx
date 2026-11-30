import { useId } from 'react';
import { avatarPalette, type AvatarPreset, type AvatarState } from './avatarPresets';

// The brand kit uses the same silhouette and eye geometry for every palette.
const bodyPath = `
M 511.50 133.00
C 486.00 133.00 432.00 138.00 400.00 150.00
C 391.11 153.33 381.03 156.67 373.00 160.00
C 364.16 163.67 357.16 167.33 350.00 171.00
C 339.59 176.33 330.42 181.67 322.00 187.00
C 311.47 193.67 303.01 200.33 294.70 207.00
C 284.73 215.00 276.24 223.00 268.20 231.00
C 258.82 240.33 250.75 249.67 243.30 259.00
C 234.79 269.67 227.72 280.33 221.10 291.00
C 213.65 303.00 207.43 315.00 201.70 327.00
C 195.33 340.33 189.97 353.67 185.30 367.00
C 180.17 381.67 176.60 396.33 172.80 411.00
C 168.66 427.00 165.20 443.00 161.70 459.00
C 157.90 476.33 154.90 493.67 151.00 511.00
C 147.10 528.33 143.00 545.67 138.30 563.00
C 133.60 580.33 128.42 597.67 122.80 615.00
C 117.18 632.33 111.13 649.67 104.60 667.00
C 98.07 684.33 91.17 701.67 83.60 719.00
C 76.03 736.33 68.07 753.67 59.20 771.00
C 50.33 788.33 40.37 805.67 30.40 823.00
C 20.62 840.00 10.13 857.00 0.00 874.00
L 0 1024
L 1024 1024
L 1024 869
C 1013.87 857.00 1003.38 840.00 993.60 823.00
C 983.63 805.67 973.67 788.33 964.80 771.00
C 955.93 753.67 947.97 736.33 940.40 719.00
C 932.83 701.67 925.93 684.33 919.40 667.00
C 912.87 649.67 906.82 632.33 901.20 615.00
C 895.58 597.67 890.40 580.33 885.70 563.00
C 881.00 545.67 876.90 528.33 873.00 511.00
C 869.10 493.67 866.10 476.33 862.30 459.00
C 858.80 443.00 855.34 427.00 851.20 411.00
C 847.40 396.33 843.83 381.67 838.70 367.00
C 834.03 353.67 828.67 340.33 822.30 327.00
C 816.57 315.00 810.35 303.00 802.90 291.00
C 796.28 280.33 789.21 269.67 780.70 259.00
C 773.25 249.67 765.18 240.33 755.80 231.00
C 747.76 223.00 739.27 215.00 729.30 207.00
C 720.99 200.33 712.53 193.67 702.00 187.00
C 693.58 181.67 684.41 176.33 674.00 171.00
C 666.84 167.33 659.84 163.67 651.00 160.00
C 642.97 156.67 632.89 153.33 624.00 150.00
C 592.00 138.00 538.00 133.00 511.50 133.00
Z
`;
const mouthPaths = {
  smile: 'M 369 565 C 400 568 450 580 512 580 C 574 580 624 568 655 565 C 627 575 587 590 512 590 C 437 590 397 575 369 565 Z',
  straight: 'M 386 572 C 436 572 588 572 638 572 C 588 582 436 582 386 572 Z',
};

const eyes = [
  { id: 'left', x: 310.3, rotation: 27.5, pupilX: 308.48, pupilRotation: 18.3, gradientStart: 275, gradientEnd: 375, lidX: 190 },
  { id: 'right', x: 713.7, rotation: -27.5, pupilX: 715.52, pupilRotation: -18.3, gradientStart: 749, gradientEnd: 649, lidX: 584 },
] as const;
const cheekStops = [
  [0, .4], [.3, .32], [.42, .1], [.5, 0], [.58, 0], [.7, .1], [.85, .32], [1, .4],
] as const;

interface Props {
  preset: AvatarPreset;
  state?: AvatarState;
  size?: number;
  className?: string;
  label?: string;
}

export function PodPondAvatar({ preset, state = 'idle', size = 32, className, label }: Props) {
  const prefix = `podpond-avatar-${useId().replace(/[^\w-]/g, '')}`;
  const id = (name: string) => `${prefix}-${name}`;
  const url = (name: string) => `url(#${id(name)})`;
  const palette = avatarPalette(preset);
  const eyeY = 385.3;
  const mouth = state === 'alert' || palette.straightMouth ? mouthPaths.straight : mouthPaths.smile;
  const background = `light-dark(${palette.background[0]}, ${palette.background[1]})`;
  const border = `light-dark(${palette.border[0]}, ${palette.border[1]})`;

  return (
    <svg className={className} width={size} height={size} viewBox="0 0 1024 1024"
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      focusable="false" data-avatar-preset={preset} data-avatar-state={state} style={{ display: 'block', flexShrink: 0 }}>
      <defs>
        <clipPath id={id('frame')}><rect width="1024" height="1024" rx="224" /></clipPath>
        <clipPath id={id('body')}><path d={bodyPath} /></clipPath>
        <linearGradient id={id('base')} x1="0" y1="133" x2="0" y2="1024" gradientUnits="userSpaceOnUse">
          {palette.bodyStops.map(([offset, color]) => <stop key={offset} offset={offset} stopColor={color} />)}
        </linearGradient>
        <radialGradient id={id('belly')}>
          {palette.bellyStops.map(([offset, color, opacity]) => (
            <stop key={offset} offset={offset} stopColor={color} stopOpacity={opacity} />
          ))}
        </radialGradient>
        <radialGradient id={id('chin')}>
          {palette.chinStops.map(([offset, color, opacity]) => (
            <stop key={offset} offset={offset} stopColor={color} stopOpacity={opacity} />
          ))}
        </radialGradient>
        <linearGradient id={id('cheeks')}>
          {cheekStops.map(([offset, opacity]) => (
            <stop key={offset} offset={offset} stopColor={palette.belly} stopOpacity={opacity} />
          ))}
        </linearGradient>
        <linearGradient id={id('warm')} x1="0" y1="900" x2="0" y2="1024" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={palette.warm} stopOpacity="0" />
          <stop offset=".55" stopColor={palette.warm} stopOpacity=".12" />
          <stop offset="1" stopColor={palette.warm} stopOpacity=".22" />
        </linearGradient>
        <linearGradient id={id('mouth')} x1="0" y1="565" x2="0" y2="590" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={palette.mouthStops[0]} />
          <stop offset=".55" stopColor={palette.mouthStops[1]} />
          <stop offset="1" stopColor={palette.mouthStops[2]} />
        </linearGradient>
        {eyes.map(eye => (
          <linearGradient key={eye.id} id={id(`green-${eye.id}`)} x1={eye.gradientStart} y1="320"
            x2={eye.gradientEnd} y2="465" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#B2E69A" />
            <stop offset=".55" stopColor="#A2DA85" />
            <stop offset="1" stopColor="#608B37" />
          </linearGradient>
        ))}
        {eyes.map(eye => (
          <clipPath key={eye.id} id={id(`eye-${eye.id}`)}>
            <ellipse cx={eye.x} cy={eyeY} rx="74.5" ry="88.8"
              transform={`rotate(${eye.rotation} ${eye.x} ${eyeY})`} />
          </clipPath>
        ))}
        <radialGradient id={id('eye-edge')}>
          <stop offset="0" stopColor="#3C5A12" stopOpacity="0" />
          <stop offset=".72" stopColor="#3C5A12" stopOpacity="0" />
          <stop offset=".92" stopColor="#3C5A12" stopOpacity=".05" />
          <stop offset="1" stopColor="#3C5A12" stopOpacity=".2" />
        </radialGradient>
        <radialGradient id={id('pupil')}>
          <stop offset="0" stopColor="#000000" />
          <stop offset=".85" stopColor="#020501" />
          <stop offset="1" stopColor="#061001" />
        </radialGradient>
        {[35, 16, 7, .5].map(radius => (
          <filter key={radius} id={id(`blur-${radius}`)} x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation={radius} />
          </filter>
        ))}
      </defs>
      <g clipPath={url('frame')}>
        <rect width="1024" height="1024" style={{ fill: background }} />
        <path d={bodyPath} fill={url('base')} />
        <g clipPath={url('body')}>
          <ellipse cx="512" cy="758" rx="445" ry="295" fill={url('belly')} filter={url('blur-35')} />
          <ellipse cx="512" cy="527" rx="258" ry="55" fill={url('chin')} filter={url('blur-16')} />
          <ellipse cx="512" cy="535" rx="570" ry="105" fill={url('cheeks')} filter={url('blur-35')} />
          <rect x="0" y="900" width="1024" height="124" fill={url('warm')} />
        </g>
        {palette.rim && <path d={bodyPath} fill="none" stroke={palette.rim.color} strokeWidth={palette.rim.width} />}
        {eyes.map(eye => {
          const rotation = `rotate(${eye.rotation} ${eye.x} ${eyeY})`;
          const ellipse = { cx: eye.x, cy: eyeY, rx: 74.5, ry: 88.8, transform: rotation };
          return (
            <g key={eye.id}>
              <ellipse cx={eye.x} cy="387" rx="78" ry="92" transform={rotation}
                fill="#8A5A10" opacity=".12" filter={url('blur-7')} />
              <g clipPath={url(`eye-${eye.id}`)}>
                <ellipse {...ellipse} fill="#A4DD86" />
                <ellipse {...ellipse} fill={url(`green-${eye.id}`)} opacity=".92" />
                <ellipse {...ellipse} fill={url('eye-edge')} />
                <g transform={state === 'thinking' ? 'translate(24 0)' : undefined}>
                  <ellipse cx={eye.pupilX} cy="399.7" rx="42.6" ry="48"
                    transform={`rotate(${eye.pupilRotation} ${eye.pupilX} 399.7)`} fill={url('pupil')} />
                </g>
                {palette.eyelid && <>
                  <rect x={eye.lidX} y="250" width="250" height={palette.eyelid.y - 250} fill={palette.eyelid.fill} />
                  <line x1={eye.lidX} y1={palette.eyelid.y} x2={eye.lidX + 250} y2={palette.eyelid.y}
                    stroke={palette.eyelid.line} strokeWidth="10" strokeLinecap="round" />
                </>}
              </g>
              <ellipse {...ellipse} fill="none" stroke="#2F4A0B" strokeWidth="2" />
            </g>
          );
        })}
        <path d={mouth} fill={url('mouth')} stroke={palette.mouthStroke} strokeWidth="1.4"
          strokeLinejoin="round" filter={url('blur-0.5')} />
      </g>
      <rect x="14" y="14" width="996" height="996" rx="210" fill="none" strokeWidth="28" style={{ stroke: border }} />
      {state !== 'idle' && <circle cx="880" cy="880" r="108" strokeWidth="36"
        style={{ fill: state === 'alert' ? '#FF5480' : 'var(--accent, #5DC3FF)', stroke: 'var(--surface-panel, #fff)' }} />}
    </svg>
  );
}

