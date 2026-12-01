import { UnitEntity } from '../entities/UnitEntity.ts';
import { BuildingEntity } from '../entities/BuildingEntity.ts';
import { GridGraph } from '../engine/pathfinding/GridGraph.ts';
import { AStar } from '../engine/pathfinding/AStar.ts';
import { CombatSystem } from '../systems/CombatSystem.ts';
import { EconomySystem } from '../systems/EconomySystem.ts';
import { TileRenderer } from '../engine/rendering/TileRenderer.ts';
import { TILE_SIZE } from '../data/terrain.ts';
import { EventBus } from '../core/EventBus.ts';
import { ResourceType } from '../data/types.ts';

export class UnitFSM {
  public static updateUnit(
    u: UnitEntity,
    dt: number,
    graph: GridGraph,
    units: UnitEntity[],
    buildings: BuildingEntity[],
    combat: CombatSystem,
    economy: EconomySystem,
    tileRenderer?: TileRenderer,
    decorations?: Array<{ x: number; y: number; type: string; current?: number; max?: number }>
  ): void {
    if (u.attackCooldown > 0) {
      u.attackCooldown -= dt;
    }

    switch (u.state) {
      case 'IDLE':
        this.handleIdle(u, units, buildings);
        break;

      case 'MOVE_TO':
        this.handleMove(u, dt, graph, units);
        break;

      case 'ATTACK_TARGET':
        this.handleAttack(u, dt, units, buildings, combat, graph);
        break;

      case 'HARVEST_SEEK':
      case 'HARVESTING':
      case 'RETURN_CARGO':
      case 'UNLOADING':
      case 'WAITING_STORAGE':
        this.handleHarvestCycle(u, dt, graph, buildings, economy, tileRenderer, decorations, units);
        break;
    }

    // Physical collision enforcement: no unit may penetrate solid building interiors
    UnitFSM.resolveBuildingCollisions(u, buildings);
  }

  private static isEnemy(uOwner: string, targetOwner: string): boolean {
    if (uOwner === 'sea_peoples') {
      // Sea Peoples exclusively target the player; they ignore neutral wildlife/lions and neutral dens
      return targetOwner === 'player';
    }
    if (uOwner === 'neutral') {
      // Neutral wildlife predators hunt only player humans
      return targetOwner === 'player';
    }
    if (uOwner === 'player') {
      // Player defends against any hostile faction (sea_peoples and wild predators)
      return targetOwner !== 'player';
    }
    return targetOwner !== uOwner;
  }

  private static handleIdle(
    u: UnitEntity,
    units: UnitEntity[],
    buildings: BuildingEntity[]
  ): void {
    if (u.isHalted) {
      return; // A halted unit strictly stands ground and never auto-acquires targets!
    }

    // Se è un'unità da combattimento, cerca nemici vicini entro raggio di guardia (8 tile)
    if (u.def.category === 'infantry' || u.def.category === 'skirmisher' || u.def.category === 'chariot') {
      const aggroRange = (u.def.attackRange || 2) * TILE_SIZE + 320;
      for (const other of units) {
        if (UnitFSM.isEnemy(u.owner, other.owner) && other.hp > 0) {
          const dist = Math.hypot(other.x - u.x, other.y - u.y);
          if (dist <= aggroRange) {
            u.targetEntityId = other.id;
            u.state = 'ATTACK_TARGET';
            u.path = [];
            return;
          }
        }
      }

      // Se non ci sono unità nemiche vicine, cerca edifici nemici (esclude strutture indistruttibili come le caverne naturali)
      for (const b of buildings) {
        if (UnitFSM.isEnemy(u.owner, b.owner) && b.hp > 0 && !b.def.indestructible && b.defId !== 'lion_den') {
          const dist = Math.hypot(b.centerX - u.x, b.centerY - u.y);
          if (dist <= aggroRange) {
            u.targetEntityId = b.id;
            u.state = 'ATTACK_TARGET';
            return;
          }
        }
      }
    }
  }

  private static handleMove(u: UnitEntity, dt: number, graph: GridGraph, units?: UnitEntity[]): void {
    if (u.isHalted) {
      u.path = [];
      u.state = 'IDLE';
      return;
    }

    // If military unit on an attack-move order, scan for encroaching enemies within aggro sight (5 tiles)
    if (u.isAttackMove && u.state === 'MOVE_TO' && units && (u.def.category === 'infantry' || u.def.category === 'skirmisher' || u.def.category === 'chariot')) {
      const aggroRange = (u.def.attackRange || 2.0) * TILE_SIZE + 180;
      for (const other of units) {
        if (UnitFSM.isEnemy(u.owner, other.owner) && other.hp > 0) {
          const dist = Math.hypot(other.x - u.x, other.y - u.y);
          if (dist <= aggroRange) {
            u.targetEntityId = other.id;
            u.state = 'ATTACK_TARGET';
            u.path = [];
            return;
          }
        }
      }
    }

    const curTx = Math.floor(u.x / TILE_SIZE);
    const curTy = Math.floor(u.y / TILE_SIZE);
    const waterEdgePx = 24;

    if (u.path.length === 0) {
      u.x = curTx * TILE_SIZE + 24;
      u.y = curTy * TILE_SIZE + 24;
      if (u.state !== 'ATTACK_TARGET') {
        u.state = 'IDLE';
      }
      return;
    }

    // Water shoreline boundary enforcement
    if (u.x < waterEdgePx) {
      u.x = waterEdgePx;
    }

    // Skip current tile waypoint if already on it or very close
    while (u.path.length > 1) {
      const firstWp = u.path[0];
      const fwTx = Math.floor(firstWp.x / TILE_SIZE);
      const fwTy = Math.floor(firstWp.y / TILE_SIZE);
      if (fwTx === curTx && fwTy === curTy && Math.hypot(firstWp.x - u.x, firstWp.y - u.y) < 14) {
        u.path.shift();
      } else {
        break;
      }
    }

    const nextWp = u.path[0];
    const nextTx = Math.floor(nextWp.x / TILE_SIZE);
    const nextTy = Math.floor(nextWp.y / TILE_SIZE);

    // Check if the next waypoint tile is blocked (unwalkable terrain, building, or occupied by another stationary unit)
    // NOTE: u.targetEntityId is EXCLUDED so attacking units never treat their attack target as an impassable obstacle!
    const isTerrainBlocked = !graph.isInBounds(nextTx, nextTy) || !graph.isWalkable(nextTx, nextTy) || nextTx < 6;
    const isOccupiedByOtherUnit = units ? units.some(other =>
      other.id !== u.id && other.id !== u.targetEntityId && other.hp > 0 &&
      (other.state === 'IDLE' || other.state === 'WAITING_STORAGE' || other.path.length === 0) &&
      (Math.floor(other.x / TILE_SIZE) === nextTx && Math.floor(other.y / TILE_SIZE) === nextTy ||
       Math.hypot(other.x - (nextTx * TILE_SIZE + 24), other.y - (nextTy * TILE_SIZE + 24)) < 28)
    ) : false;

    if (isTerrainBlocked || isOccupiedByOtherUnit) {
      // The direct waypoint ahead is blocked!
      // Firmly snap to current tile center first to avoid overlapping or springing
      u.x = Math.max(waterEdgePx, curTx * TILE_SIZE + 24);
      u.y = curTy * TILE_SIZE + 24;

      const finalWp = u.path[u.path.length - 1];
      let goalTx = Math.floor(finalWp.x / TILE_SIZE);
      let goalTy = Math.floor(finalWp.y / TILE_SIZE);

      // Check if destination tile itself is occupied or unwalkable
      const isGoalOccupied = units ? units.some(other =>
        other.id !== u.id && other.hp > 0 &&
        Math.floor(other.x / TILE_SIZE) === goalTx &&
        Math.floor(other.y / TILE_SIZE) === goalTy
      ) : false;

      if (isGoalOccupied || !graph.isWalkable(goalTx, goalTy) || goalTx < 6) {
        // If current position is already adjacent to the target, we have arrived!
        const isAdjacent = Math.abs(curTx - goalTx) <= 1 && Math.abs(curTy - goalTy) <= 1;
        if (isAdjacent) {
          u.path = [];
          if (u.state !== 'ATTACK_TARGET') {
            u.state = 'IDLE';
          }
          return;
        }

        // Find nearest free adjacent tile to the destination
        const neighborOffsets = [
          { dx: 0, dy: 1 }, { dx: 0, dy: -1 }, { dx: 1, dy: 0 }, { dx: -1, dy: 0 },
          { dx: 1, dy: 1 }, { dx: -1, dy: 1 }, { dx: 1, dy: -1 }, { dx: -1, dy: -1 }
        ];
        let bestAdjTile: { tx: number; ty: number } | null = null;
        let bestDist = Infinity;

        for (const off of neighborOffsets) {
          const atx = goalTx + off.dx;
          const aty = goalTy + off.dy;
          if (atx >= 6 && graph.isInBounds(atx, aty) && graph.isWalkable(atx, aty)) {
            const isTaken = units ? units.some(other =>
              other.id !== u.id && other.hp > 0 &&
              Math.floor(other.x / TILE_SIZE) === atx &&
              Math.floor(other.y / TILE_SIZE) === aty
            ) : false;
            if (!isTaken) {
              const d = Math.hypot(atx - curTx, aty - curTy);
              if (d < bestDist) {
                bestDist = d;
                bestAdjTile = { tx: atx, ty: aty };
              }
            }
          }
        }

        if (bestAdjTile) {
          if (curTx === bestAdjTile.tx && curTy === bestAdjTile.ty) {
            u.path = [];
            if (u.state !== 'ATTACK_TARGET') {
              u.state = 'IDLE';
            }
            return;
          }
          goalTx = bestAdjTile.tx;
          goalTy = bestAdjTile.ty;
        } else {
          // No free tile around destination: stop in current tile center
          u.path = [];
          if (u.state !== 'ATTACK_TARGET') {
            u.state = 'IDLE';
          }
          return;
        }
      }

      // Collect all tiles blocked by other stationary or blocking units
      const blockedKeys = new Set<number>();
      if (units) {
        for (const other of units) {
          if (other.id !== u.id && other.hp > 0) {
            const otx = Math.floor(other.x / TILE_SIZE);
            const oty = Math.floor(other.y / TILE_SIZE);
            if (otx !== curTx || oty !== curTy) {
              blockedKeys.add(oty * graph.width + otx);
            }
          }
        }
      }

      // Seek alternative path detour around the blocked tile
      const altPath = AStar.findPath(graph, { tx: curTx, ty: curTy }, { tx: goalTx, ty: goalTy }, 2500, blockedKeys);

      if (altPath.length > 1) {
        // Detour found: update path to navigate around obstacle
        u.path = altPath.slice(1).map(c => ({
          x: Math.max(waterEdgePx, c.tx * TILE_SIZE + 24),
          y: c.ty * TILE_SIZE + 24
        }));
        return; // Start detour on next frame
      } else {
        // No alternative route found: halt cleanly in current tile center
        u.path = [];
        u.state = 'IDLE';
        return;
      }
    }

    if (u.path.length === 0) {
      u.x = Math.max(waterEdgePx, curTx * TILE_SIZE + 24);
      u.y = curTy * TILE_SIZE + 24;
      u.state = 'IDLE';
      return;
    }

    const currentWp = u.path[0];
    const targetWpX = Math.max(waterEdgePx, currentWp.x);
    const targetWpY = currentWp.y;
    const dx = targetWpX - u.x;
    const dy = targetWpY - u.y;
    const dist = Math.hypot(dx, dy);
    const speedPx = u.def.speed * TILE_SIZE * dt;

    if (dist <= speedPx) {
      u.x = targetWpX;
      u.y = targetWpY;
      u.path.shift();
      if (u.path.length === 0) {
        // Destination arrived: center firmly on the tile
        const endTx = Math.floor(u.x / TILE_SIZE);
        const endTy = Math.floor(u.y / TILE_SIZE);
        u.x = Math.max(waterEdgePx, endTx * TILE_SIZE + 24);
        u.y = endTy * TILE_SIZE + 24;
        u.state = 'IDLE';
      }
    } else {
      u.x += (dx / dist) * speedPx;
      u.y += (dy / dist) * speedPx;
      if (u.x < waterEdgePx) u.x = waterEdgePx;
    }
  }

  private static handleAttack(
    u: UnitEntity,
    dt: number,
    units: UnitEntity[],
    buildings: BuildingEntity[],
    combat: CombatSystem,
    _graph: GridGraph
  ): void {
    if (u.targetEntityId === null) {
      u.state = 'IDLE';
      return;
    }

    let targetX = 0;
    let targetY = 0;
    let isBuilding = false;
    let dist = 0;
    let attackDx = 0;
    let attackDy = 0;
    const isRanged = u.def.category === 'skirmisher' || u.def.category === 'chariot';
    // Melee attack range must reach diagonal tile centers (67.88px) without trying to take an impossible half-step!
    const attackRangePx = isRanged
      ? (u.def.attackRange || 4.2) * TILE_SIZE
      : Math.max((u.def.attackRange || 1.3) * TILE_SIZE, 76);

    const targetUnit = units.find(unit => unit.id === u.targetEntityId);
    if (targetUnit) {
      targetX = targetUnit.x;
      targetY = targetUnit.y;
      attackDx = targetX - u.x;
      attackDy = targetY - u.y;
      dist = Math.hypot(attackDx, attackDy);
    } else {
      const targetB = buildings.find(b => b.id === u.targetEntityId);
      if (targetB) {
        if (targetB.def.indestructible || targetB.defId === 'lion_den') {
          u.targetEntityId = null;
          u.state = 'IDLE';
          u.path = [];
          return;
        }
        targetX = targetB.centerX;
        targetY = targetB.centerY;
        isBuilding = true;

        // Calculate closest point on the exterior wall of the building
        const bMinX = targetB.tx * TILE_SIZE;
        const bMaxX = (targetB.tx + targetB.def.width) * TILE_SIZE;
        const bMinY = targetB.ty * TILE_SIZE;
        const bMaxY = (targetB.ty + targetB.def.height) * TILE_SIZE;

        const clampX = Math.max(bMinX, Math.min(bMaxX, u.x));
        const clampY = Math.max(bMinY, Math.min(bMaxY, u.y));
        attackDx = clampX - u.x;
        attackDy = clampY - u.y;
        dist = Math.hypot(attackDx, attackDy);
      } else {
        // Bersaglio morto o non trovato
        u.targetEntityId = null;
        u.state = 'IDLE';
        return;
      }
    }

    const curTx = Math.floor(u.x / TILE_SIZE);
    const curTy = Math.floor(u.y / TILE_SIZE);
    const destTx = Math.floor(targetX / TILE_SIZE);
    const destTy = Math.floor(targetY / TILE_SIZE);
    const isAdjacentTile = Math.abs(curTx - destTx) <= 1 && Math.abs(curTy - destTy) <= 1;

    if (dist <= attackRangePx || (!isRanged && isAdjacentTile)) {
      // In gittata: ferma il movimento e attacca
      u.path = [];

      if (u.attackCooldown <= 0) {
        u.attackCooldown = u.def.attackCooldown || 1.0;

        if (u.defId === 'composite_bowman') {
          combat.fireProjectile(u.x, u.y, u.targetEntityId, isBuilding, u.def.damage || 20, 'arrow', dist);
          EventBus.get().emit('audio:arrow');
        } else if (u.def.category === 'skirmisher') {
          combat.fireProjectile(u.x, u.y, u.targetEntityId, isBuilding, u.def.damage || 12, 'sling_stone', dist);
          EventBus.get().emit('audio:arrow');
        } else if (u.def.category === 'chariot') {
          combat.fireProjectile(u.x, u.y, u.targetEntityId, isBuilding, u.def.damage || 28, 'arrow', dist);
          EventBus.get().emit('audio:arrow');
        } else {
          // Attacco corpo a corpo immediato
          EventBus.get().emit('audio:combat_hit');
          if (isBuilding) {
            const b = buildings.find(b => b.id === u.targetEntityId);
            if (b) {
              if (b.def.indestructible || b.defId === 'lion_den') {
                EventBus.get().emit('fx:floating_text', {
                  text: 'INDESTRUCTIBLE!',
                  color: '#94a3b8',
                  x: b.centerX,
                  y: b.centerY - 24
                });
                u.targetEntityId = null;
                u.state = 'IDLE';
                return;
              }
              let dmg = u.def.damage || 15;
              if (u.def.damageType === 'fire') {
                dmg = Math.floor(dmg * 1.5);
                EventBus.get().emit('fx:floating_text', {
                  text: `FIRE! -${dmg}`,
                  color: '#f97316',
                  x: b.centerX + (Math.random() - 0.5) * 16,
                  y: b.centerY - 24
                });
              } else {
                EventBus.get().emit('fx:floating_text', {
                  text: `-${dmg}`,
                  color: '#f59e0b',
                  x: b.centerX + (Math.random() - 0.5) * 16,
                  y: b.centerY - 20
                });
              }
              EventBus.get().emit('fx:combat_hit', {
                x: b.centerX + (Math.random() - 0.5) * 16,
                y: b.centerY + (Math.random() - 0.5) * 16,
                color: '#d97706'
              });

              if (b.takeDamage(dmg)) {
                EventBus.get().emit('audio:explosion');
                EventBus.get().emit('combat:building_destroyed', b);
                u.targetEntityId = null;
                u.state = 'IDLE';
                this.handleIdle(u, units, buildings);
              }
            }
          } else {
            const victim = units.find(unit => unit.id === u.targetEntityId);
            if (victim) {
              let dmg = u.def.damage || 16;
              let isCrit = false;
              // Khopesh bronze warriors deliver devastating critical sickle-cleaves
              if (u.defId === 'bronze_swordsman' && Math.random() < 0.28) {
                dmg = Math.floor(dmg * 1.5);
                isCrit = true;
              } else if (u.defId === 'iron_champion' && Math.random() < 0.32) {
                dmg = Math.floor(dmg * 1.5);
                isCrit = true;
              }

              EventBus.get().emit('fx:floating_text', {
                text: isCrit ? `CRIT! -${dmg}` : `-${dmg}`,
                color: isCrit ? '#fde047' : '#ef4444',
                x: victim.x + (Math.random() - 0.5) * 8,
                y: victim.y - 20
              });
              EventBus.get().emit('fx:combat_hit', {
                x: victim.x,
                y: victim.y,
                color: isCrit ? '#fde047' : '#fbbf24'
              });

              const dead = victim.takeDamage(dmg);
              if (dead) {
                EventBus.get().emit('combat:unit_killed', victim);
                u.targetEntityId = null;
                u.state = 'IDLE';
                // Immediately acquire another target if available
                this.handleIdle(u, units, buildings);
              } else if (!victim.isHalted && (victim.targetEntityId === null || victim.state === 'IDLE' || (victim.state === 'MOVE_TO' && victim.isAttackMove))) {
                // Immediate tactical retaliation against the attacker if valid enemy and not explicitly halted
                if (UnitFSM.isEnemy(victim.owner, u.owner)) {
                  victim.targetEntityId = u.id;
                  victim.state = 'ATTACK_TARGET';
                  victim.path = [];
                }
              }
            }
          }
        }
      }
    } else {
      // Out of attack range: close distance towards target smoothly
      if (u.path.length === 0) {
        const pathCoords = AStar.findPath(_graph, { tx: curTx, ty: curTy }, { tx: destTx, ty: destTy }, 2500);
        if (pathCoords.length > 0) {
          const finalCoords = (pathCoords.length > 1 && pathCoords[0].tx === curTx && pathCoords[0].ty === curTy)
            ? pathCoords.slice(1)
            : pathCoords;
          u.path = finalCoords.map(c => ({
            x: c.tx * TILE_SIZE + 24,
            y: c.ty * TILE_SIZE + 24
          }));
        }
      }

      if (u.path.length > 0) {
        const wp = u.path[0];
        const dx = wp.x - u.x;
        const dy = wp.y - u.y;
        const dWp = Math.hypot(dx, dy);
        const step = u.def.speed * TILE_SIZE * dt;
        if (dWp <= step || dWp < 6) {
          u.x = wp.x;
          u.y = wp.y;
          u.path.shift();
        } else {
          u.x += (dx / dWp) * step;
          u.y += (dy / dWp) * step;
        }

        // Check if now arrived in range during movement
        const currentDist = Math.hypot(targetX - u.x, targetY - u.y);
        const nowTx = Math.floor(u.x / TILE_SIZE);
        const nowTy = Math.floor(u.y / TILE_SIZE);
        const nowAdjacent = Math.abs(nowTx - destTx) <= 1 && Math.abs(nowTy - destTy) <= 1;
        if (currentDist <= attackRangePx || (!isRanged && nowAdjacent)) {
          u.path = [];
        }
      } else {
        // Direct bee-line closing when path is clear or close
        const step = u.def.speed * TILE_SIZE * dt;
        if (dist > 0) {
          const moveDist = Math.min(step, Math.max(0, dist - (isRanged ? attackRangePx * 0.7 : 36)));
          u.x += (attackDx / dist) * moveDist;
          u.y += (attackDy / dist) * moveDist;
        }
      }
    }
  }

  // --- Strict Building Collision Barrier (Prevents entering building interiors) ---
  public static resolveBuildingCollisions(u: UnitEntity, buildings: BuildingEntity[]): void {
    const r = 13; // Unit collision radius
    for (const b of buildings) {
      // Foundations are flat ground slabs that units can walk over freely
      if (b.defId === 'cyclopean_slab') continue;

      const bMinX = b.tx * TILE_SIZE;
      const bMaxX = (b.tx + b.def.width) * TILE_SIZE;
      const bMinY = b.ty * TILE_SIZE;
      const bMaxY = (b.ty + b.def.height) * TILE_SIZE;

      // Check AABB overlap with unit circle
      if (u.x + r > bMinX && u.x - r < bMaxX && u.y + r > bMinY && u.y - r < bMaxY) {
        // Eject unit cleanly to the closest exterior face tile center
        const distLeft = (u.x + r) - bMinX;
        const distRight = bMaxX - (u.x - r);
        const distTop = (u.y + r) - bMinY;
        const distBottom = bMaxY - (u.y - r);

        const minDist = Math.min(distLeft, distRight, distTop, distBottom);
        const curTy = Math.floor(u.y / TILE_SIZE);
        const curTx = Math.floor(u.x / TILE_SIZE);

        if (minDist === distLeft) {
          const ejTx = Math.max(6, b.tx - 1);
          u.x = ejTx * TILE_SIZE + 24;
          u.y = curTy * TILE_SIZE + 24;
        } else if (minDist === distRight) {
          const ejTx = b.tx + b.def.width;
          u.x = ejTx * TILE_SIZE + 24;
          u.y = curTy * TILE_SIZE + 24;
        } else if (minDist === distTop) {
          const ejTy = b.ty - 1;
          u.x = Math.max(6 * TILE_SIZE + 24, curTx * TILE_SIZE + 24);
          u.y = ejTy * TILE_SIZE + 24;
        } else {
          const ejTy = b.ty + b.def.height;
          u.x = Math.max(6 * TILE_SIZE + 24, curTx * TILE_SIZE + 24);
          u.y = ejTy * TILE_SIZE + 24;
        }

        // Cancel movement trying to push through a solid building
        if (u.path.length > 0) {
          u.path = [];
          u.state = 'IDLE';
        }
      }
    }
  }

  // --- Strict Unit-to-Unit Collision & Tile Occupancy Separation ---
  // Guarantees idle units do not stack infinitely on the same tile.
  // Units actively in combat or marching are NEVER disrupted or forced into IDLE!
  public static resolveUnitCollisions(units: UnitEntity[], buildings: BuildingEntity[]): void {
    const occupiedTiles = new Map<number, UnitEntity>();

    for (const u of units) {
      if (u.hp <= 0) continue;
      // Do NOT interrupt combat, attacking units, or units with active orders!
      const isStationary = (u.state === 'IDLE' || u.state === 'WAITING_STORAGE') && u.path.length === 0;
      if (!isStationary) continue;

      const tx = Math.floor(u.x / TILE_SIZE);
      const ty = Math.floor(u.y / TILE_SIZE);
      u.x = tx * TILE_SIZE + 24;
      u.y = ty * TILE_SIZE + 24;

      const key = ty * 10000 + tx;
      const resident = occupiedTiles.get(key);
      if (!resident) {
        occupiedTiles.set(key, u);
      } else {
        // Two idle stationary units sharing the exact same tile: relocate the secondary unit to the nearest free adjacent tile
        const neighborOffsets = [
          { dx: 0, dy: 1 }, { dx: 0, dy: -1 }, { dx: 1, dy: 0 }, { dx: -1, dy: 0 },
          { dx: 1, dy: 1 }, { dx: -1, dy: 1 }, { dx: 1, dy: -1 }, { dx: -1, dy: -1 },
          { dx: 0, dy: 2 }, { dx: 0, dy: -2 }, { dx: 2, dy: 0 }, { dx: -2, dy: 0 }
        ];

        for (const off of neighborOffsets) {
          const atx = tx + off.dx;
          const aty = ty + off.dy;
          const aKey = aty * 10000 + atx;
          if (!occupiedTiles.has(aKey)) {
            const insideB = buildings.some(b =>
              b.defId !== 'cyclopean_slab' &&
              atx >= b.tx && atx < b.tx + b.def.width &&
              aty >= b.ty && aty < b.ty + b.def.height
            );
            if (!insideB) {
              u.x = atx * TILE_SIZE + 24;
              u.y = aty * TILE_SIZE + 24;
              u.path = [];
              occupiedTiles.set(aKey, u);
              break;
            }
          }
        }
      }
    }

    // 2. Eject any unit from solid building interiors
    for (const u of units) {
      if (u.hp <= 0) continue;
      UnitFSM.resolveBuildingCollisions(u, buildings);
    }
  }

  public static findNearestVein(
    tileRenderer: TileRenderer,
    fromTx: number,
    fromTy: number,
    oreType: string,
    maxRadius: number = 25
  ): { tx: number; ty: number } | null {
    const targetTileType = `vein_${oreType}`;
    let bestCoord: { tx: number; ty: number } | null = null;
    let bestDist = Infinity;

    for (let dy = -maxRadius; dy <= maxRadius; dy++) {
      for (let dx = -maxRadius; dx <= maxRadius; dx++) {
        const tx = fromTx + dx;
        const ty = fromTy + dy;
        if (tileRenderer.getTile(tx, ty) === targetTileType) {
          const dist = Math.hypot(dx, dy);
          if (dist < bestDist) {
            bestDist = dist;
            bestCoord = { tx, ty };
          }
        }
      }
    }
    return bestCoord;
  }

  public static findNearestTree(
    decorations: Array<{ x: number; y: number; type: string; current?: number; max?: number }>,
    fromTx: number,
    fromTy: number,
    maxRadius: number = 25
  ): { x: number; y: number; type: string; current?: number; max?: number } | null {
    let bestTree: { x: number; y: number; type: string; current?: number; max?: number } | null = null;
    let bestDist = Infinity;
    for (const d of decorations) {
      if (d.type === 'cedar' && (d.current === undefined || d.current > 0)) {
        const dist = Math.hypot(d.x - fromTx, d.y - fromTy);
        if (dist <= maxRadius && dist < bestDist) {
          bestDist = dist;
          bestTree = d;
        }
      }
    }
    return bestTree;
  }

  private static handleHarvestCycle(
    u: UnitEntity,
    dt: number,
    graph: GridGraph,
    buildings: BuildingEntity[],
    economy: EconomySystem,
    tileRenderer?: TileRenderer,
    decorations?: Array<{ x: number; y: number; type: string; current?: number; max?: number }>,
    units?: UnitEntity[]
  ): void {
    if (u.def.category !== 'worker') {
      u.state = 'IDLE';
      return;
    }

    const maxCargo = u.def.cargoCapacity || 120;
    const isTimber = u.currentCargoType === 'timber';

    // 1. HARVEST_SEEK: Navigates to the assigned ore vein or cedar tree
    if (u.state === 'HARVEST_SEEK') {
      if (!u.targetMineCoord) {
        u.state = 'IDLE';
        return;
      }

      // Check if target was depleted or felled before arrival
      if (isTimber && decorations) {
        const tree = decorations.find(
          d => d.type === 'cedar' && (d.current === undefined || d.current > 0) &&
          Math.hypot(d.x - (u.targetMineCoord!.tx + 0.5), d.y - (u.targetMineCoord!.ty + 0.5)) < 1.2
        );
        if (!tree) {
          const nextTree = UnitFSM.findNearestTree(decorations, u.targetMineCoord.tx, u.targetMineCoord.ty);
          if (nextTree) {
            u.targetMineCoord = { tx: Math.floor(nextTree.x), ty: Math.floor(nextTree.y) };
            u.path = [];
          } else {
            u.targetMineCoord = null;
            if (u.currentCargoAmount > 0) u.state = 'RETURN_CARGO';
            else u.state = 'IDLE';
            return;
          }
        }
      } else if (!isTimber && tileRenderer) {
        const curTile = tileRenderer.getTile(u.targetMineCoord.tx, u.targetMineCoord.ty);
        if (!curTile.startsWith('vein_')) {
          const nextVein = UnitFSM.findNearestVein(tileRenderer, u.targetMineCoord.tx, u.targetMineCoord.ty, u.currentCargoType || 'copper');
          if (nextVein) {
            u.targetMineCoord = nextVein;
            u.path = [];
          } else {
            u.targetMineCoord = null;
            if (u.currentCargoAmount > 0) u.state = 'RETURN_CARGO';
            else u.state = 'IDLE';
            return;
          }
        }
      }

      const mineTargetX = u.targetMineCoord.tx * TILE_SIZE + 24;
      const mineTargetY = u.targetMineCoord.ty * TILE_SIZE + 24;
      const distToMine = Math.hypot(mineTargetX - u.x, mineTargetY - u.y);

      // Within harvesting reach (1.5 tiles)
      if (distToMine <= TILE_SIZE * 1.5) {
        u.path = [];
        u.state = 'HARVESTING';
        u.harvestCooldown = 0;
        return;
      }

      // If path exhausted before arriving, recompute A* path
      if (u.path.length === 0) {
        const curTx = Math.floor(u.x / TILE_SIZE);
        const curTy = Math.floor(u.y / TILE_SIZE);
        const pathCoords = AStar.findPath(graph, { tx: curTx, ty: curTy }, { tx: u.targetMineCoord.tx, ty: u.targetMineCoord.ty });
        if (pathCoords.length > 0) {
          u.path = pathCoords.map(c => ({ x: c.tx * TILE_SIZE + 24, y: c.ty * TILE_SIZE + 24 }));
        } else {
          u.state = 'IDLE';
          return;
        }
      }

      this.handleMove(u, dt, graph, units);
      return;
    }

    // 2. HARVESTING: Chipping ore into pack baskets or felling cedar timber
    if (u.state === 'HARVESTING') {
      u.harvestAnimationTimer = (u.harvestAnimationTimer || 0) + dt;
      u.harvestCooldown += dt * (u.def.harvestSpeed || 18);

      if (u.harvestCooldown >= 10) {
        u.harvestCooldown = 0;
        const needed = maxCargo - u.currentCargoAmount;
        const want = Math.min(10, needed);

        let extracted = want;
        let isDepleted = false;

        if (isTimber && decorations && u.targetMineCoord) {
          const tree = decorations.find(
            d => d.type === 'cedar' && Math.hypot(d.x - (u.targetMineCoord!.tx + 0.5), d.y - (u.targetMineCoord!.ty + 0.5)) < 1.2
          );
          if (tree) {
            if (tree.current === undefined) { tree.current = 240; tree.max = 240; }
            extracted = Math.min(want, tree.current);
            tree.current -= extracted;
            if (tree.current <= 0) {
              tree.current = 0;
              tree.type = 'stump';
              isDepleted = true;
              EventBus.get().emit('fx:floating_text', {
                text: `CEDAR TREE FELLED!`,
                color: '#f59e0b',
                x: tree.x * TILE_SIZE,
                y: tree.y * TILE_SIZE - 20
              });
              EventBus.get().emit('audio:build');
              const nextTree = UnitFSM.findNearestTree(decorations, Math.floor(tree.x), Math.floor(tree.y));
              u.targetMineCoord = nextTree ? { tx: Math.floor(nextTree.x), ty: Math.floor(nextTree.y) } : null;
            }
          } else {
            isDepleted = true;
          }
        } else if (!isTimber && tileRenderer && u.targetMineCoord) {
          const harvestResult = tileRenderer.harvestVein(u.targetMineCoord.tx, u.targetMineCoord.ty, want);
          extracted = harvestResult.harvested;
          isDepleted = harvestResult.depleted;
          if (isDepleted) {
            graph.setTileCost(u.targetMineCoord.tx, u.targetMineCoord.ty, 10);
            const oreLabel = (u.currentCargoType || 'ore').toUpperCase();
            EventBus.get().emit('fx:floating_text', {
              text: `${oreLabel} VEIN DEPLETED!`,
              color: '#ef4444',
              x: u.targetMineCoord.tx * TILE_SIZE + 24,
              y: u.targetMineCoord.ty * TILE_SIZE + 12
            });
            EventBus.get().emit('audio:combat_hit');
            EventBus.get().emit('advisor:message', {
              speaker: 'burna_khabir',
              text: `Wanax, an ore vein has been exhausted! The earth gives no more.`,
              isAlert: false
            });
          }
        }

        u.currentCargoAmount = Math.min(maxCargo, u.currentCargoAmount + extracted);
        EventBus.get().emit('audio:harvest');

        // Check if cargo full OR deposit depleted
        if (u.currentCargoAmount >= maxCargo || isDepleted) {
          if (isDepleted && !isTimber && tileRenderer && u.targetMineCoord) {
            const nextVein = UnitFSM.findNearestVein(tileRenderer, u.targetMineCoord.tx, u.targetMineCoord.ty, u.currentCargoType || 'copper');
            u.targetMineCoord = nextVein;
          }

          if (u.currentCargoAmount >= maxCargo || (isDepleted && (!u.targetMineCoord || u.currentCargoAmount > 0))) {
            // Locate nearest valid dropoff depot: Acropolis and Granary accept all cargo; Foundry accepts ores/stone
            const dropoffs = buildings.filter(
              b => b.owner === u.owner && b.buildProgress >= 1.0 && (
                b.defId === 'acropolis' ||
                b.defId === 'granary' ||
                (b.defId === 'bronze_foundry' && (u.currentCargoType === 'copper' || u.currentCargoType === 'tin' || u.currentCargoType === 'iron' || u.currentCargoType === 'stone')) ||
                (b.defId === 'iron_smelter' && u.currentCargoType === 'iron') ||
                (b.defId === 'primitive_bloomery' && (u.currentCargoType === 'iron' || u.currentCargoType === 'stone' || u.currentCargoType === 'copper')) ||
                (b.defId === 'peoples_armory' && (u.currentCargoType === 'iron' || u.currentCargoType === 'grain' || u.currentCargoType === 'stone' || u.currentCargoType === 'copper'))
              )
            );
            if (dropoffs.length > 0) {
              dropoffs.sort((a, b) => Math.hypot(a.centerX - u.x, a.centerY - u.y) - Math.hypot(b.centerX - u.x, b.centerY - u.y));
              const nearest = dropoffs[0];
              const curTx = Math.floor(u.x / TILE_SIZE);
              const curTy = Math.floor(u.y / TILE_SIZE);
              const dropTx = nearest.tx + Math.floor(nearest.def.width / 2);
              const dropTy = nearest.ty + nearest.def.height; // Front entrance

              const pathCoords = AStar.findPath(graph, { tx: curTx, ty: curTy }, { tx: dropTx, ty: dropTy });
              if (pathCoords.length > 0) {
                u.path = pathCoords.map(c => ({ x: c.tx * TILE_SIZE + 24, y: c.ty * TILE_SIZE + 24 }));
              } else {
                u.path = [{ x: nearest.centerX, y: nearest.centerY }];
              }
              u.state = 'RETURN_CARGO';
            } else {
              u.state = 'IDLE';
            }
          } else if (isDepleted && u.targetMineCoord) {
            u.path = [];
            u.state = 'HARVEST_SEEK';
          }
        }
      }
      return;
    }

    // 3. RETURN_CARGO: Hauling ore, timber, or stone to the depot
    if (u.state === 'RETURN_CARGO') {
      let nearest: BuildingEntity | null = null;
      if (u.targetDropoffBuildingId) {
        nearest = buildings.find(b => b.id === u.targetDropoffBuildingId && b.owner === u.owner) || null;
      }
      if (!nearest) {
        const dropoffs = buildings.filter(
          b => b.owner === u.owner && b.buildProgress >= 1.0 && (
            b.defId === 'acropolis' ||
            b.defId === 'granary' ||
            (b.defId === 'bronze_foundry' && (u.currentCargoType === 'copper' || u.currentCargoType === 'tin' || u.currentCargoType === 'iron' || u.currentCargoType === 'stone')) ||
            (b.defId === 'iron_smelter' && u.currentCargoType === 'iron') ||
            (b.defId === 'primitive_bloomery' && (u.currentCargoType === 'iron' || u.currentCargoType === 'stone' || u.currentCargoType === 'copper')) ||
            (b.defId === 'peoples_armory' && (u.currentCargoType === 'iron' || u.currentCargoType === 'grain' || u.currentCargoType === 'stone' || u.currentCargoType === 'copper'))
          )
        );
        if (dropoffs.length === 0) {
          u.state = 'IDLE';
          return;
        }
        dropoffs.sort((a, b) => Math.hypot(a.centerX - u.x, a.centerY - u.y) - Math.hypot(b.centerX - u.x, b.centerY - u.y));
        nearest = dropoffs[0];
      }

      const distToDropoff = Math.hypot(nearest.centerX - u.x, nearest.centerY - u.y);
      const reachDist = (Math.max(nearest.def.width, nearest.def.height) + 1.2) * TILE_SIZE * 0.7;

      if (distToDropoff <= reachDist || u.path.length === 0) {
        // Depot reached: Unload cargo
        if (u.currentCargoType && u.currentCargoAmount > 0) {
          const type = u.currentCargoType as ResourceType;
          let remainingSpace = economy.getRemainingStorage(type);

          // If storage full and NOT a direct manual player order to this depot:
          if (remainingSpace <= 0 && !u.isManualDropoffOrder) {
            u.state = 'WAITING_STORAGE';
            u.path = [];
            EventBus.get().emit('fx:floating_text', {
              text: `STORAGE FULL! [${type.toUpperCase()}]`,
              color: '#ef4444',
              x: u.x,
              y: u.y - 24
            });
            EventBus.get().emit('advisor:message', {
              speaker: 'burna_khabir',
              text: `Wanax, our storerooms are packed to the brim with ${type}! Build Granaries or Foundries to expand storage capacity.`,
              isAlert: true
            });
            return;
          }

          let added = 0;
          if (u.isManualDropoffOrder && remainingSpace < u.currentCargoAmount) {
            // Player explicitly directed donkey to deposit cargo into this Megaron / Granary:
            // Store cargo directly into royal reserve
            economy.resources[type] += u.currentCargoAmount;
            added = u.currentCargoAmount;
            economy.checkStorageAlerts();
            EventBus.get().emit('economy:changed', economy.resources);
          } else {
            added = economy.addResource(type, u.currentCargoAmount);
          }
          u.currentCargoAmount -= added;
          EventBus.get().emit('audio:build');

          const colorMap: Record<string, string> = {
            tin: '#93c5fd',
            copper: '#fbbf24',
            iron: '#cbd5e1',
            grain: '#fde047',
            stone: '#e2e8f0',
            timber: '#f59e0b'
          };

          EventBus.get().emit('fx:floating_text', {
            text: `+${added} ${type.toUpperCase()}`,
            color: colorMap[type] || '#4ade80',
            x: u.x,
            y: u.y - 24
          });

          if (u.currentCargoAmount > 0) {
            // Partial unload because storage filled up!
            u.state = 'WAITING_STORAGE';
            u.path = [];
            EventBus.get().emit('fx:floating_text', {
              text: `STORAGE FULL! [${u.currentCargoAmount} LEFT]`,
              color: '#f59e0b',
              x: u.x,
              y: u.y - 38
            });
            return;
          }
        }

        u.currentCargoAmount = 0;
        u.isManualDropoffOrder = false;
        u.targetDropoffBuildingId = null;

        // "FALLO RIPARTIRE" - Restore harvest target and immediately resume journey back to the vein/trees
        const harvestTarget = u.targetMineCoord || u.lastHarvestCoord;
        if (harvestTarget) {
          u.targetMineCoord = { ...harvestTarget };
          u.lastHarvestCoord = { ...harvestTarget };

          if (isTimber && decorations) {
            const tree = decorations.find(
              d => d.type === 'cedar' && (d.current === undefined || d.current > 0) &&
              Math.hypot(d.x - (u.targetMineCoord!.tx + 0.5), d.y - (u.targetMineCoord!.ty + 0.5)) < 1.2
            );
            if (!tree) {
              const nextTree = UnitFSM.findNearestTree(decorations, u.targetMineCoord.tx, u.targetMineCoord.ty);
              u.targetMineCoord = nextTree ? { tx: Math.floor(nextTree.x), ty: Math.floor(nextTree.y) } : null;
            }
          } else if (!isTimber && tileRenderer) {
            const curTile = tileRenderer.getTile(u.targetMineCoord.tx, u.targetMineCoord.ty);
            if (!curTile.startsWith('vein_')) {
              u.targetMineCoord = UnitFSM.findNearestVein(tileRenderer, u.targetMineCoord.tx, u.targetMineCoord.ty, u.currentCargoType || u.lastCargoType || 'copper');
            }
          }
        } else {
          // If no previous target recorded, locate nearest available resource node
          if (isTimber && decorations) {
            const nextTree = UnitFSM.findNearestTree(decorations, Math.floor(u.x / TILE_SIZE), Math.floor(u.y / TILE_SIZE));
            if (nextTree) u.targetMineCoord = { tx: Math.floor(nextTree.x), ty: Math.floor(nextTree.y) };
          } else if (tileRenderer) {
            const nextVein = UnitFSM.findNearestVein(tileRenderer, Math.floor(u.x / TILE_SIZE), Math.floor(u.y / TILE_SIZE), u.currentCargoType || u.lastCargoType || 'copper');
            if (nextVein) u.targetMineCoord = nextVein;
          }
        }

        if (u.targetMineCoord) {
          const curTx = Math.floor(u.x / TILE_SIZE);
          const curTy = Math.floor(u.y / TILE_SIZE);
          const pathCoords = AStar.findPath(graph, { tx: curTx, ty: curTy }, { tx: u.targetMineCoord.tx, ty: u.targetMineCoord.ty });
          if (pathCoords.length > 0) {
            u.path = pathCoords.map(c => ({ x: c.tx * TILE_SIZE + 24, y: c.ty * TILE_SIZE + 24 }));
          } else {
            u.path = [{ x: u.targetMineCoord.tx * TILE_SIZE + 24, y: u.targetMineCoord.ty * TILE_SIZE + 24 }];
          }
          u.state = 'HARVEST_SEEK';
          EventBus.get().emit('advisor:message', {
            speaker: 'burna_khabir',
            text: `Caravan unloaded at ${nearest.def.name}! Returning to extraction grounds.`,
            isAlert: false
          });
        } else {
          u.state = 'IDLE';
        }
      } else {
        this.handleMove(u, dt, graph, units);
      }
      return;
    }

    // 4. WAITING_STORAGE: Donkey holds cargo at the depot waiting for storage capacity to free up
    if (u.state === 'WAITING_STORAGE') {
      if (!u.currentCargoType || u.currentCargoAmount <= 0) {
        const harvestTarget = u.targetMineCoord || u.lastHarvestCoord;
        u.targetMineCoord = harvestTarget ? { ...harvestTarget } : null;
        u.state = u.targetMineCoord ? 'HARVEST_SEEK' : 'IDLE';
        return;
      }

      const type = u.currentCargoType as ResourceType;
      const space = economy.getRemainingStorage(type);
      if (space > 0) {
        const added = economy.addResource(type, u.currentCargoAmount);
        u.currentCargoAmount -= added;
        EventBus.get().emit('audio:build');

        const colorMap: Record<string, string> = {
          tin: '#93c5fd',
          copper: '#fbbf24',
          iron: '#cbd5e1',
          grain: '#fde047',
          stone: '#e2e8f0',
          timber: '#f59e0b'
        };

        EventBus.get().emit('fx:floating_text', {
          text: `+${added} ${type.toUpperCase()}`,
          color: colorMap[type] || '#4ade80',
          x: u.x,
          y: u.y - 24
        });

        if (u.currentCargoAmount <= 0) {
          u.currentCargoAmount = 0;
          const harvestTarget = u.targetMineCoord || u.lastHarvestCoord;
          if (harvestTarget) {
            u.targetMineCoord = { ...harvestTarget };
            u.lastHarvestCoord = { ...harvestTarget };
            u.state = 'HARVEST_SEEK';
            u.path = [];
          } else {
            u.state = 'IDLE';
          }
        }
      }
      return;
    }
  }
}
