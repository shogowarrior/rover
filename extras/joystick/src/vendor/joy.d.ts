// joy.js, vendored unmodified (AGENTS.md); vite.config.ts makes it a module
// whose default export is its JoyStick. Only what the Driver uses.
export interface StickStatus {
  xPosition: number;
  yPosition: number;
  x: string;
  y: string;
  cardinalDirection: string;
}

export interface JoyStickParameters {
  title?: string;
  width?: number;
  height?: number;
  internalFillColor?: string;
  internalLineWidth?: number;
  internalStrokeColor?: string;
  externalLineWidth?: number;
  externalStrokeColor?: string;
  autoReturnToCenter?: boolean;
}

export interface JoyStickInstance {
  GetWidth(): number;
  GetHeight(): number;
  GetPosX(): number;
  GetPosY(): number;
  GetX(): string;
  GetY(): string;
  GetDir(): string;
}

declare const JoyStick: new (container: string, parameters?: JoyStickParameters, callback?: (status: StickStatus) => void) => JoyStickInstance;
export default JoyStick;
