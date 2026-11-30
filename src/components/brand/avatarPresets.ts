type GradientStop = readonly [offset: number, color: string, opacity?: number];

interface AvatarPalette {
  name: string;
  primary: string;
  belly: string;
  background: readonly [light: string, dark: string];
  border: readonly [light: string, dark: string];
  bodyStops: readonly GradientStop[];
  bellyStops: readonly GradientStop[];
  chinStops: readonly GradientStop[];
  warm: string;
  mouthStops: readonly [string, string, string];
  mouthStroke: string;
  straightMouth: boolean;
  rim?: { color: string; width: number };
  eyelid?: { fill: string; line: string; y: number };
}

// Palette values from the PodPond Brand Kit v2.
export const avatarPresets = {
  router: {
    name: '奶油柠檬黄',
    primary: '#FDD449',
    belly: '#FAA536',
    background: ['#FFFBEB', '#272210'],
    border: ['#FDE68A', '#574718'],
    bodyStops: [
      [0, '#FEF6B5'],
      [0.0135, '#FEF27C'],
      [0.0303, '#FEF16D'],
      [0.0527, '#FEF164'],
      [0.0976, '#FDEF5F'],
      [0.1425, '#FDEB5C'],
      [0.1874, '#FDE858'],
      [0.2772, '#FDE251'],
      [0.3221, '#FEDF50'],
      [0.4119, '#FDD94D'],
      [0.4792, '#FCD54A'],
      [0.5466, '#FDD449'],
      [0.6364, '#FED950'],
      [0.7486, '#FED74D'],
      [0.8608, '#FEDD52'],
      [0.9731, '#FEE250'],
      [1, '#FEE34E'],
    ],
    bellyStops: [
      [0, '#FAA536', 0.9],
      [0.45, '#F9A538', 0.84],
      [0.7, '#FAAD3F', 0.6],
      [0.9, '#FBC44A', 0.12],
      [1, '#FDD24F', 0],
    ],
    chinStops: [
      [0, '#FFF0A0', 0.58],
      [0.55, '#FFE9A0', 0.22],
      [1, '#FFE49A', 0],
    ],
    warm: '#F6A234',
    mouthStops: ['#4A1000', '#501300', '#4B0F00'],
    mouthStroke: '#4D1200',
    straightMouth: false,
  },
  worker1: {
    name: '樱花粉',
    primary: '#FF8BBE',
    belly: '#F25A98',
    background: ['#FFF1F7', '#2B1420'],
    border: ['#FBCFE8', '#6B2447'],
    bodyStops: [
      [0, '#FFE8F2'],
      [0.16, '#FFC2DC'],
      [0.5, '#FFA3CB'],
      [0.85, '#FF94C3'],
      [1, '#FF8BBE'],
    ],
    bellyStops: [
      [0, '#F25A98', 0.88],
      [0.45, '#F25A98', 0.78],
      [0.72, '#F774AB', 0.45],
      [0.92, '#FFA0C8', 0.1],
      [1, '#FFA3CB', 0],
    ],
    chinStops: [
      [0, '#FFF5FA', 0.65],
      [0.55, '#FFEBF4', 0.28],
      [1, '#FFE8F2', 0],
    ],
    warm: '#EB5290',
    mouthStops: ['#7A103B', '#871443', '#7A103B'],
    mouthStroke: '#7A103B',
    straightMouth: false,
  },
  worker2: {
    name: '苏打晴空蓝',
    primary: '#5DC3FF',
    belly: '#2997E8',
    background: ['#EFF9FF', '#102433'],
    border: ['#BAE6FD', '#1D527A'],
    bodyStops: [
      [0, '#E3F6FF'],
      [0.18, '#AEE4FF'],
      [0.52, '#7BD0FF'],
      [0.86, '#68C8FF'],
      [1, '#5DC3FF'],
    ],
    bellyStops: [
      [0, '#2997E8', 0.88],
      [0.45, '#2997E8', 0.78],
      [0.72, '#47AEF2', 0.45],
      [0.92, '#78CEFF', 0.1],
      [1, '#7BD0FF', 0],
    ],
    chinStops: [
      [0, '#F0FAFF', 0.65],
      [0.55, '#E6F7FF', 0.28],
      [1, '#E3F6FF', 0],
    ],
    warm: '#228CE0',
    mouthStops: ['#0B3A6E', '#0E4480', '#0B3A6E'],
    mouthStroke: '#0B3A6E',
    straightMouth: false,
  },
  worker3: {
    name: '香芋丁香紫',
    primary: '#B58FFF',
    belly: '#8D5CEB',
    background: ['#F6F2FF', '#201733'],
    border: ['#DDD6FE', '#4C3382'],
    bodyStops: [
      [0, '#F5ECFF'],
      [0.18, '#DFCAFF'],
      [0.52, '#C9A8FF'],
      [0.86, '#BE9AFF'],
      [1, '#B58FFF'],
    ],
    bellyStops: [
      [0, '#8D5CEB', 0.88],
      [0.45, '#8D5CEB', 0.78],
      [0.72, '#A377F5', 0.45],
      [0.92, '#C5A3FF', 0.1],
      [1, '#C9A8FF', 0],
    ],
    chinStops: [
      [0, '#FAF6FF', 0.65],
      [0.55, '#F6EFFF', 0.28],
      [1, '#F5ECFF', 0],
    ],
    warm: '#804EE3',
    mouthStops: ['#45188A', '#511EA1', '#45188A'],
    mouthStroke: '#45188A',
    straightMouth: false,
  },
  guardrail: {
    name: '珊瑚甜橙',
    primary: '#FF8552',
    belly: '#EA5426',
    background: ['#FFF4EE', '#2E1810'],
    border: ['#FED7AA', '#7A351B'],
    bodyStops: [
      [0, '#FFECE2'],
      [0.18, '#FFC3A6'],
      [0.52, '#FF9D6E'],
      [0.86, '#FF8E5C'],
      [1, '#FF8552'],
    ],
    bellyStops: [
      [0, '#EA5426', 0.88],
      [0.45, '#EA5426', 0.78],
      [0.72, '#F27249', 0.45],
      [0.92, '#FF9B6B', 0.1],
      [1, '#FF9D6E', 0],
    ],
    chinStops: [
      [0, '#FFF6F0', 0.65],
      [0.55, '#FFEFE6', 0.28],
      [1, '#FFECE2', 0],
    ],
    warm: '#E04B1F',
    mouthStops: ['#6B1C08', '#7A220B', '#6B1C08'],
    mouthStroke: '#6B1C08',
    straightMouth: true,
    eyelid: { fill: '#FFB089', line: '#6B1C08', y: 356 },
  },
  watchdog: {
    name: '海盐冰青',
    primary: '#4ADED3',
    belly: '#14B8AD',
    background: ['#EDFEFC', '#0E2826'],
    border: ['#99F6E4', '#1A5E59'],
    bodyStops: [
      [0, '#DBFDF9'],
      [0.18, '#9EF4EC'],
      [0.52, '#68EAE0'],
      [0.86, '#54E2D7'],
      [1, '#4ADED3'],
    ],
    bellyStops: [
      [0, '#14B8AD', 0.88],
      [0.45, '#14B8AD', 0.78],
      [0.72, '#33CCC1', 0.45],
      [0.92, '#66E8DE', 0.1],
      [1, '#68EAE0', 0],
    ],
    chinStops: [
      [0, '#EEFFFD', 0.65],
      [0.55, '#E2FEFB', 0.28],
      [1, '#DBFDF9', 0],
    ],
    warm: '#0FA89E',
    mouthStops: ['#0C4F4A', '#115E59', '#0C4F4A'],
    mouthStroke: '#0C4F4A',
    straightMouth: false,
  },
  watchdogAlert: {
    name: '西瓜绯红',
    primary: '#FF5480',
    belly: '#E11D52',
    background: ['#FFF0F4', '#2E111B'],
    border: ['#FECDD3', '#7D1E3B'],
    bodyStops: [
      [0, '#FFE3EB'],
      [0.18, '#FFA3BC'],
      [0.52, '#FF6E92'],
      [0.86, '#FF5D86'],
      [1, '#FF5480'],
    ],
    bellyStops: [
      [0, '#E11D52', 0.88],
      [0.45, '#E11D52', 0.78],
      [0.72, '#F04371', 0.45],
      [0.92, '#FF6C91', 0.1],
      [1, '#FF6E92', 0],
    ],
    chinStops: [
      [0, '#FFF2F5', 0.65],
      [0.55, '#FFE8EE', 0.28],
      [1, '#FFE3EB', 0],
    ],
    warm: '#D4174A',
    mouthStops: ['#6B0A26', '#7F0E2E', '#6B0A26'],
    mouthStroke: '#6B0A26',
    straightMouth: true,
  },
  fastpath: {
    name: '冰雾浅蓝白',
    primary: '#C8DCFF',
    belly: '#8EAEED',
    background: ['#F4F8FF', '#131D30'],
    border: ['#BFDBFE', '#314973'],
    bodyStops: [
      [0, '#F6F9FF'],
      [0.2, '#E7F0FF'],
      [0.55, '#DCE8FF'],
      [0.88, '#D0E1FF'],
      [1, '#C8DCFF'],
    ],
    bellyStops: [
      [0, '#8EAEED', 0.85],
      [0.48, '#8EAEED', 0.7],
      [0.75, '#A8C2F5', 0.38],
      [0.94, '#D5E4FF', 0.08],
      [1, '#DCE8FF', 0],
    ],
    chinStops: [
      [0, '#FFFFFF', 0.8],
      [0.55, '#F8FBFF', 0.35],
      [1, '#F6F9FF', 0],
    ],
    warm: '#7FA1E8',
    mouthStops: ['#274480', '#2E4E91', '#274480'],
    mouthStroke: '#274480',
    straightMouth: true,
    rim: { color: '#8CA9E6', width: 4 },
  },
  human: {
    name: '白桃奶杏',
    primary: '#FFBF9B',
    belly: '#EC885C',
    background: ['#FFF7F2', '#2B1B14'],
    border: ['#FED7C3', '#6E4230'],
    bodyStops: [
      [0, '#FFF6EE'],
      [0.18, '#FFE3D1'],
      [0.52, '#FFD2B8'],
      [0.86, '#FFC7A6'],
      [1, '#FFBF9B'],
    ],
    bellyStops: [
      [0, '#EC885C', 0.86],
      [0.46, '#EC885C', 0.74],
      [0.74, '#F5A582', 0.42],
      [0.92, '#FFD0B5', 0.1],
      [1, '#FFD2B8', 0],
    ],
    chinStops: [
      [0, '#FFF9F5', 0.75],
      [0.55, '#FFF5EE', 0.32],
      [1, '#FFF6EE', 0],
    ],
    warm: '#E37C50',
    mouthStops: ['#662410', '#752B14', '#662410'],
    mouthStroke: '#662410',
    straightMouth: false,
    rim: { color: '#E6A280', width: 3 },
  },
} as const satisfies Record<string, AvatarPalette>;

export type AvatarPreset = keyof typeof avatarPresets;
export type AvatarState = 'idle' | 'thinking' | 'alert';

export function avatarPalette(preset: AvatarPreset): AvatarPalette {
  return avatarPresets[preset];
}
