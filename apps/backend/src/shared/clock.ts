/** Horloge injectable : indispensable aux tests d'échéances et de sessions (jamais de sleep). */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
