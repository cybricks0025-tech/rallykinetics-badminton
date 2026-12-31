import { MathUtils, Quaternion, Vector3 } from 'three';
import { COURT, SHUTTLE, type ShotType, getNetHeightAtX } from '../config/constants.ts';

export type HitterSide = 'player' | 'opponent' | 'feeder';

export interface ShuttleEvents {
  onBounce?: (pos: Vector3, isIn: boolean, lastHitter: HitterSide) => void;
  onNetHit?: (pos: Vector3) => void;
  onNetTape?: (pos: Vector3) => void;
}

export interface PredictedTrajectory {
  points: Vector3[];
  landingPos: Vector3;
  timeToLand: number;
  hitsNet: boolean;
  interceptAtZ: (zTarget: number) => { pos: Vector3; vel: Vector3; time: number } | null;
  interceptBelowY: (yTarget: number) => { pos: Vector3; vel: Vector3; time: number } | null;
}

const _up = new Vector3(0, 1, 0);
const _negY = new Vector3(0, -1, 0);
const _altAxis = new Vector3(1, 0, 0);
const _tmpDir = new Vector3();
const _targetQuat = new Quaternion();
const _flipQuat = new Quaternion();
const _spinQuat = new Quaternion();

function accel(vx: number, vy: number, vz: number, out: { x: number; y: number; z: number }): void {
  const speedSq = vx * vx + vy * vy + vz * vz;
  const speed = Math.sqrt(speedSq);
  // Goose-feather skirt radially compresses at high smash/clear launch speeds (35-105 m/s),
  // temporarily lowering drag area by up to ~14% before reopening as speed drops
  const compression = 1 - 0.14 * (speedSq / (speedSq + 48 * 48));
  const drag = SHUTTLE.DRAG_K * compression * speed;
  out.x = -drag * vx;
  out.y = -SHUTTLE.GRAVITY - drag * vy;
  out.z = -drag * vz;
}

export function rk4Step(
  pos: { x: number; y: number; z: number },
  vel: { x: number; y: number; z: number },
  dt: number
): void {
  const a1 = { x: 0, y: 0, z: 0 };
  const a2 = { x: 0, y: 0, z: 0 };
  const a3 = { x: 0, y: 0, z: 0 };
  const a4 = { x: 0, y: 0, z: 0 };

  const p1x = vel.x;
  const p1y = vel.y;
  const p1z = vel.z;
  accel(vel.x, vel.y, vel.z, a1);

  const half = 0.5 * dt;
  const v2x = vel.x + a1.x * half;
  const v2y = vel.y + a1.y * half;
  const v2z = vel.z + a1.z * half;
  accel(v2x, v2y, v2z, a2);

  const v3x = vel.x + a2.x * half;
  const v3y = vel.y + a2.y * half;
  const v3z = vel.z + a2.z * half;
  accel(v3x, v3y, v3z, a3);

  const v4x = vel.x + a3.x * dt;
  const v4y = vel.y + a3.y * dt;
  const v4z = vel.z + a3.z * dt;
  accel(v4x, v4y, v4z, a4);

  const sixth = dt / 6;
  pos.x += (p1x + 2 * v2x + 2 * v3x + v4x) * sixth;
  pos.y += (p1y + 2 * v2y + 2 * v3y + v4y) * sixth;
  pos.z += (p1z + 2 * v2z + 2 * v3z + v4z) * sixth;

  vel.x += (a1.x + 2 * a2.x + 2 * a3.x + a4.x) * sixth;
  vel.y += (a1.y + 2 * a2.y + 2 * a3.y + a4.y) * sixth;
  vel.z += (a1.z + 2 * a2.z + 2 * a3.z + a4.z) * sixth;
}

export class ShuttlePhysics {
  public position = new Vector3(0, 1.5, -5.0);
  public velocity = new Vector3(0, 0, 0);
  public active = false;
  public lastHitter: HitterSide = 'feeder';
  public launchSpeedKmh = 0;
  public apexY = 0;
  public flightTime = 0;
  public orientationQuat = new Quaternion();
  private readonly flightDirQuat = new Quaternion();
  public flipTimer = 0;
  public flipAxis = new Vector3(1, 0, 0);
  public tumbleTimer = 0;
  public nutationAngle = 0;
  private nutationVel = 0;
  public tumbleAngle = 0;
  private tumbleVel = 0;
  private spinRate = 0;
  public spinAngle = 0;
  public trajectoryHistory: Vector3[] = [];
  public lastHitInBounds = true;

  public settling = false;
  private settleTimer = 0;
  private settleRockAngle = 0;
  private settleRockVel = 0;
  private readonly settleVel = new Vector3();

  private accumulator = 0;
  private events: ShuttleEvents;
  private tapeCooldown = 0;
  private historyTimer = 0;
  private maxHistory = 64;

  constructor(events: ShuttleEvents = {}) {
    this.events = events;
  }

  public setHeldPose(pos: Vector3, corkForwardDir: Vector3): void {
    this.active = false;
    this.settling = false;
    this.velocity.set(0, 0, 0);
    this.position.copy(pos);
    _tmpDir.copy(corkForwardDir);
    if (_tmpDir.lengthSq() < 1e-6) {
      _tmpDir.set(0, -0.55, -0.84);
    }
    _tmpDir.normalize();
    this.flightDirQuat.setFromUnitVectors(_negY, _tmpDir);
    this.orientationQuat.copy(this.flightDirQuat);
    this.nutationAngle = 0;
    this.nutationVel = 0;
    this.tumbleAngle = 0;
    this.tumbleVel = 0;
    this.spinRate = 0;
  }

  public launch(startPos: Vector3, initialVel: Vector3, hitter: HitterSide, shotType?: ShotType): void {
    const wasActive = this.active;
    const prevNose = new Vector3(0, -1, 0).applyQuaternion(this.orientationQuat);

    this.position.copy(startPos);
    this.velocity.copy(initialVel);
    this.active = true;
    this.settling = false;
    this.settleTimer = 0;
    this.settleRockAngle = 0;
    this.settleRockVel = 0;
    this.lastHitter = hitter;
    this.launchSpeedKmh = initialVel.length() * 3.6;
    this.apexY = startPos.y;
    this.flightTime = 0;
    this.accumulator = 0;
    this.tapeCooldown = 0;
    this.historyTimer = 0;
    this.trajectoryHistory.length = 0;
    this.trajectoryHistory.push(startPos.clone());

    // Cork turnaround nutation oscillator driven by real aerodynamic restoring torque
    this.flipTimer = SHUTTLE.FLIP_DURATION;
    if (shotType === 'net') {
      this.tumbleTimer = 0.24;
      this.tumbleVel = 24.0;
    } else if (shotType === 'drop') {
      this.tumbleTimer = 0.11;
      this.tumbleVel = 9.5;
    } else {
      this.tumbleTimer = 0;
      this.tumbleVel = 0;
    }
    this.tumbleAngle = 0;

    _tmpDir.copy(initialVel).normalize();
    if (wasActive) {
      this.flipAxis.crossVectors(prevNose, _tmpDir);
    } else {
      this.flipAxis.crossVectors(_tmpDir, _up);
    }
    if (this.flipAxis.lengthSq() < 1e-4) {
      this.flipAxis.crossVectors(_tmpDir, _up);
    }
    if (this.flipAxis.lengthSq() < 1e-4) {
      this.flipAxis.copy(_altAxis);
    } else {
      this.flipAxis.normalize();
    }

    const rawDelta = wasActive ? prevNose.angleTo(_tmpDir) : Math.PI * 0.72;
    this.nutationAngle = MathUtils.clamp(rawDelta, 0.85, 2.75);
    this.nutationVel = 0;
    this.spinRate = SHUTTLE.SPIN_RATE_RAD * Math.min(1.6, initialVel.length() / 8);

    this.flightDirQuat.setFromUnitVectors(_negY, _tmpDir);
    _flipQuat.setFromAxisAngle(this.flipAxis, this.nutationAngle);
    this.orientationQuat.copy(_flipQuat).multiply(this.flightDirQuat).normalize();
  }

  public getSpeedMs(): number {
    return this.velocity.length();
  }

  public getSpeedKmh(): number {
    return this.velocity.length() * 3.6;
  }

  public stop(): void {
    this.active = false;
    this.settling = false;
    this.settleTimer = 0;
    this.velocity.set(0, 0, 0);
  }

  public update(dt: number): void {
    if (!this.active) {
      if (this.settling) {
        this.settleTimer -= dt;
        this.settleVel.y -= SHUTTLE.GRAVITY * dt;
        this.position.x += this.settleVel.x * dt;
        this.position.y += this.settleVel.y * dt;
        this.position.z += this.settleVel.z * dt;

        const damp = Math.exp(-5.5 * dt);
        this.settleVel.x *= damp;
        this.settleVel.z *= damp;

        if (this.position.y <= SHUTTLE.FLOOR_RADIUS) {
          this.position.y = SHUTTLE.FLOOR_RADIUS;
          if (Math.abs(this.settleVel.y) > 0.25) {
            this.settleVel.y = Math.abs(this.settleVel.y) * 0.34;
            this.settleRockVel += (this.settleRockAngle >= 0 ? -1 : 1) * 5.2;
          } else {
            this.settleVel.y = 0;
          }
        }

        // Damped rocking onto the feather skirt rim (~32° nose-down resting posture) with decelerating spin
        const kRock = 62;
        const cRock = 2 * Math.sqrt(kRock) * 0.48;
        const rDt = Math.min(dt, 1 / 60);
        this.settleRockVel += (-kRock * this.settleRockAngle - cRock * this.settleRockVel) * rDt;
        this.settleRockAngle = MathUtils.clamp(this.settleRockAngle + this.settleRockVel * rDt, -0.55, 0.55);

        const flatDir = _tmpDir.set(this.settleVel.x, -0.56, this.settleVel.z);
        if (flatDir.lengthSq() < 1e-4) flatDir.set(0, -0.56, -1);
        flatDir.normalize();
        _targetQuat.setFromUnitVectors(_negY, flatDir);
        _flipQuat.setFromAxisAngle(this.flipAxis, this.settleRockAngle);
        _targetQuat.premultiply(_flipQuat);
        this.flightDirQuat.slerp(_targetQuat, Math.min(1, dt * 8.5));

        this.spinRate *= Math.exp(-5.0 * dt);
        this.spinAngle = (this.spinAngle + this.spinRate * dt) % (Math.PI * 2);
        _spinQuat.setFromAxisAngle(_negY, this.spinAngle);
        this.orientationQuat.copy(this.flightDirQuat).multiply(_spinQuat).normalize();

        const speed = this.settleVel.length();
        if (this.settleTimer <= 0 || (speed < 0.08 && this.position.y <= SHUTTLE.FLOOR_RADIUS + 0.002 && Math.abs(this.settleRockAngle) < 0.04)) {
          this.position.y = SHUTTLE.FLOOR_RADIUS;
          this.settling = false;
        }
      }
      return;
    }

    this.tapeCooldown = Math.max(0, this.tapeCooldown - dt);
    this.accumulator += dt;

    const h = SHUTTLE.SUBSTEP;
    const prev = { x: this.position.x, y: this.position.y, z: this.position.z };
    const curr = { x: this.position.x, y: this.position.y, z: this.position.z };
    const vel = { x: this.velocity.x, y: this.velocity.y, z: this.velocity.z };

    while (this.accumulator >= h) {
      this.accumulator -= h;
      prev.x = curr.x;
      prev.y = curr.y;
      prev.z = curr.z;

      rk4Step(curr, vel, h);
      this.flightTime += h;

      if (curr.y > this.apexY) {
        this.apexY = curr.y;
      }

      // Segment-based net and tape collision
      if (this.tapeCooldown <= 0 && ((prev.z > 0 && curr.z <= 0) || (prev.z < 0 && curr.z >= 0))) {
        const dz = curr.z - prev.z;
        const t = Math.abs(dz) > 1e-6 ? -prev.z / dz : 0.5;
        const xCross = prev.x + (curr.x - prev.x) * t;
        const yCross = prev.y + (curr.y - prev.y) * t;

        if (Math.abs(xCross) <= COURT.NET_POST_X + 0.04) {
          const hNet = getNetHeightAtX(xCross);
          if (yCross < hNet - 0.045 && yCross >= hNet - COURT.NET_DEPTH) {
            // Hit net mesh: realistic dampened flutter-drop along the net face
            curr.z = prev.z >= 0 ? 0.025 : -0.025;
            vel.x *= 0.10;
            vel.y *= 0.18;
            vel.z *= -0.08;
            this.tumbleTimer = 0.32;
            this.tumbleVel = 18.0;
            this.tapeCooldown = 0.2;
            this.position.set(curr.x, curr.y, curr.z);
            this.velocity.set(vel.x, vel.y, vel.z);
            this.events.onNetHit?.(new Vector3(xCross, yCross, 0));
          } else if (yCross >= hNet - 0.045 && yCross <= hNet + 0.025) {
            // Net tape dribble (擦網滾網)
            vel.x *= 0.72;
            vel.z *= 0.42;
            vel.y = Math.max(vel.y * 0.55, 1.85);
            curr.y = Math.max(curr.y, hNet + 0.03);
            this.tumbleTimer = 0.28;
            this.tumbleVel = 22.0;
            this.tapeCooldown = 0.25;
            this.position.set(curr.x, curr.y, curr.z);
            this.velocity.set(vel.x, vel.y, vel.z);
            this.events.onNetTape?.(new Vector3(xCross, hNet, 0));
          }
        }
      }

      // Segment-based floor collision
      if (curr.y <= SHUTTLE.FLOOR_RADIUS && prev.y > SHUTTLE.FLOOR_RADIUS) {
        const dy = prev.y - curr.y;
        const t = dy > 1e-6 ? (prev.y - SHUTTLE.FLOOR_RADIUS) / dy : 1;
        const xLand = prev.x + (curr.x - prev.x) * t;
        const zLand = prev.z + (curr.z - prev.z) * t;

        this.position.set(xLand, SHUTTLE.FLOOR_RADIUS, zLand);
        this.velocity.set(0, 0, 0);
        this.active = false;
        this.settling = true;
        this.settleTimer = 0.68;
        this.settleRockAngle = 0.28;
        this.settleRockVel = 3.2;
        this.settleVel.set(vel.x * 0.24, Math.min(1.5, Math.abs(vel.y) * 0.22 + 0.35), vel.z * 0.24);
        const isIn =
          Math.abs(xLand) <= COURT.HALF_SINGLES_WIDTH + 0.02 &&
          Math.abs(zLand) <= COURT.HALF_LENGTH + 0.02;
        this.lastHitInBounds = isIn;
        this.trajectoryHistory.push(this.position.clone());
        this.events.onBounce?.(this.position.clone(), isIn, this.lastHitter);
        return;
      }

      // Fallback hard clamp
      if (curr.y < SHUTTLE.FLOOR_RADIUS) {
        this.position.set(curr.x, SHUTTLE.FLOOR_RADIUS, curr.z);
        this.velocity.set(0, 0, 0);
        this.active = false;
        this.settling = true;
        this.settleTimer = 0.68;
        this.settleRockAngle = 0.28;
        this.settleRockVel = 3.2;
        this.settleVel.set(vel.x * 0.24, Math.min(1.5, Math.abs(vel.y) * 0.22 + 0.35), vel.z * 0.24);
        const isIn =
          Math.abs(curr.x) <= COURT.HALF_SINGLES_WIDTH + 0.02 &&
          Math.abs(curr.z) <= COURT.HALF_LENGTH + 0.02;
        this.lastHitInBounds = isIn;
        this.trajectoryHistory.push(this.position.clone());
        this.events.onBounce?.(this.position.clone(), isIn, this.lastHitter);
        return;
      }
    }

    this.position.set(curr.x, curr.y, curr.z);
    this.velocity.set(vel.x, vel.y, vel.z);

    // Record ribbon trail smoothly
    this.historyTimer += dt;
    if (this.historyTimer >= 0.009) {
      this.historyTimer = 0;
      this.trajectoryHistory.push(this.position.clone());
      if (this.trajectoryHistory.length > this.maxHistory) {
        this.trajectoryHistory.shift();
      }
    }

    // Update aerodynamic orientation via substepped 2nd-order nutation oscillator (cork leads along velocity, -Y is cork nose)
    const speed = this.velocity.length();
    if (speed > 0.2) {
      _tmpDir.copy(this.velocity).multiplyScalar(1 / speed);
      _targetQuat.setFromUnitVectors(_negY, _tmpDir);
      this.flightDirQuat.slerp(_targetQuat, Math.min(1, dt * 28));

      // Keep public countdown timers synced for compatibility
      if (this.tumbleTimer > 0) this.tumbleTimer = Math.max(0, this.tumbleTimer - dt);
      if (this.flipTimer > 0) this.flipTimer = Math.max(0, this.flipTimer - dt);

      // Substepped restoring torque oscillator (unconditionally stable even at 380 km/h / 105 m/s)
      const kAero = 260 + speed * 38;
      const cAero = 2 * Math.sqrt(kAero) * 0.34;
      const substeps = Math.max(1, Math.min(8, Math.ceil(dt / (1 / 240))));
      const subDt = dt / substeps;
      for (let s = 0; s < substeps; s++) {
        this.nutationVel += (-kAero * this.nutationAngle - cAero * this.nutationVel) * subDt;
        this.nutationAngle = MathUtils.clamp(this.nutationAngle + this.nutationVel * subDt, -Math.PI, Math.PI);
      }

      // End-over-end tumble spin damped cleanly by aerodynamic skirt drag
      if (Math.abs(this.tumbleVel) > 0.01 || Math.abs(this.tumbleAngle) > 0.01) {
        this.tumbleAngle += this.tumbleVel * dt;
        this.tumbleVel *= Math.exp(-(6.5 + speed * 0.45) * dt);
        if (Math.abs(this.tumbleVel) < 0.05) {
          this.tumbleAngle *= Math.exp(-8.0 * dt);
        }
      } else {
        this.tumbleAngle = 0;
        this.tumbleVel = 0;
      }

      // Decoupled axial spin prevents spin-vs-slerp wobble during slow-motion replay
      this.spinRate = SHUTTLE.SPIN_RATE_RAD * Math.min(1.6, speed / 8);
      this.spinAngle = (this.spinAngle + this.spinRate * dt) % (Math.PI * 2);

      _flipQuat.setFromAxisAngle(this.flipAxis, this.nutationAngle + this.tumbleAngle);
      _spinQuat.setFromAxisAngle(_negY, this.spinAngle);
      this.orientationQuat.copy(_flipQuat).multiply(this.flightDirQuat).multiply(_spinQuat).normalize();
    }
  }

  public predictTrajectory(maxTime = 3.0): PredictedTrajectory {
    const pos = { x: this.position.x, y: this.position.y, z: this.position.z };
    const vel = { x: this.velocity.x, y: this.velocity.y, z: this.velocity.z };
    const prev = { x: pos.x, y: pos.y, z: pos.z };

    const dt = 1 / 120;
    const samples: { pos: Vector3; vel: Vector3; time: number }[] = [];
    const points: Vector3[] = [];
    let t = 0;
    let hitsNet = false;

    samples.push({
      pos: new Vector3(pos.x, pos.y, pos.z),
      vel: new Vector3(vel.x, vel.y, vel.z),
      time: 0,
    });
    points.push(new Vector3(pos.x, pos.y, pos.z));

    const landingPos = new Vector3(pos.x, SHUTTLE.FLOOR_RADIUS, pos.z);
    let timeToLand = 0;

    let step = 0;
    while (t < maxTime) {
      prev.x = pos.x;
      prev.y = pos.y;
      prev.z = pos.z;

      rk4Step(pos, vel, dt);
      t += dt;
      step++;

      if (!hitsNet && ((prev.z > 0 && pos.z <= 0) || (prev.z < 0 && pos.z >= 0))) {
        const dz = pos.z - prev.z;
        const f = Math.abs(dz) > 1e-6 ? -prev.z / dz : 0.5;
        const xCross = prev.x + (pos.x - prev.x) * f;
        const yCross = prev.y + (pos.y - prev.y) * f;
        if (Math.abs(xCross) <= COURT.NET_POST_X && yCross < getNetHeightAtX(xCross) - 0.04) {
          hitsNet = true;
        }
      }

      if (step % 2 === 0) {
        samples.push({
          pos: new Vector3(pos.x, pos.y, pos.z),
          vel: new Vector3(vel.x, vel.y, vel.z),
          time: t,
        });
        points.push(new Vector3(pos.x, pos.y, pos.z));
      }

      if (pos.y <= SHUTTLE.FLOOR_RADIUS) {
        const dy = prev.y - pos.y;
        const f = dy > 1e-6 ? (prev.y - SHUTTLE.FLOOR_RADIUS) / dy : 1;
        landingPos.set(
          prev.x + (pos.x - prev.x) * f,
          SHUTTLE.FLOOR_RADIUS,
          prev.z + (pos.z - prev.z) * f
        );
        timeToLand = t - dt * (1 - f);
        points.push(landingPos.clone());
        break;
      }
      landingPos.set(pos.x, pos.y, pos.z);
      timeToLand = t;
    }

    return {
      points,
      landingPos,
      timeToLand,
      hitsNet,
      interceptAtZ: (zTarget: number) => {
        for (let i = 1; i < samples.length; i++) {
          const a = samples[i - 1];
          const b = samples[i];
          if ((a.pos.z <= zTarget && b.pos.z >= zTarget) || (a.pos.z >= zTarget && b.pos.z <= zTarget)) {
            const dz = b.pos.z - a.pos.z;
            const f = Math.abs(dz) > 1e-6 ? (zTarget - a.pos.z) / dz : 0;
            return {
              pos: new Vector3().lerpVectors(a.pos, b.pos, f),
              vel: new Vector3().lerpVectors(a.vel, b.vel, f),
              time: a.time + (b.time - a.time) * f,
            };
          }
        }
        return null;
      },
      interceptBelowY: (yTarget: number) => {
        for (let i = 1; i < samples.length; i++) {
          const a = samples[i - 1];
          const b = samples[i];
          if (a.vel.y <= 0 && a.pos.y >= yTarget && b.pos.y <= yTarget) {
            const dy = a.pos.y - b.pos.y;
            const f = dy > 1e-6 ? (a.pos.y - yTarget) / dy : 0;
            return {
              pos: new Vector3().lerpVectors(a.pos, b.pos, f),
              vel: new Vector3().lerpVectors(a.vel, b.vel, f),
              time: a.time + (b.time - a.time) * f,
            };
          }
        }
        return null;
      },
    };
  }
}
