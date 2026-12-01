import { ScenarioData, WaveDefinition, GridCoord } from '../data/types.ts';
import type { TacticalDirectorSnapshot } from '../services/SaveManager.ts';
import { UnitEntity } from '../entities/UnitEntity.ts';
import { BuildingEntity } from '../entities/BuildingEntity.ts';
import { GridGraph } from '../engine/pathfinding/GridGraph.ts';
import { FlowField } from '../engine/pathfinding/FlowField.ts';
import { AStar } from '../engine/pathfinding/AStar.ts';
import { EventBus } from '../core/EventBus.ts';
import { TILE_SIZE } from '../data/terrain.ts';

export interface LandingShip {
  id: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  targetDockX: number;
  speed: number;
  waveNum: number;
  state: 'ARRIVING' | 'UNLOADING' | 'DEPARTING' | 'COMPLETED';
  pendingUnits: Array<{ type: string; count: number }>;
  totalUnitsCount: number;
  unitsSpawned: number;
  disembarkTimer: number;
  departWaitTimer: number;
  facing: number;
  gangplankDown: boolean;
}

export class TacticalDirector {
  private waves: WaveDefinition[] = [];
  private elapsedTime: number = 0;
  private flowField: FlowField;
  private nextEntityId: number = 10000;
  public landingShips: LandingShip[] = [];
  public totalShipsLanded: number = 0;
  public totalWavesSpawned: number = 0;
  public totalWavesCount: number = 0;
  private waveUnitIds: Map<number, Set<number>> = new Map();
  private waveRepelled: Set<number> = new Set();
  private campSpawnTimers: Map<number, number> = new Map();
  public forceFinalWave: boolean = false;

  constructor(scenario: ScenarioData, width: number, height: number) {
    this.flowField = new FlowField(width, height);
    for (const opp of scenario.opponents) {
      if (opp.waves) {
        this.waves.push(...opp.waves);
      }
    }
    // Ordina per tempo di innesco
    this.waves.sort((a, b) => a.triggerTimeSeconds - b.triggerTimeSeconds);
    this.totalWavesCount = this.waves.length;

    EventBus.get().on('tactical:trigger_final_wave', () => {
      this.forceFinalWave = true;
    });
  }

  public update(
    dt: number,
    graph: GridGraph,
    units: UnitEntity[],
    playerTargetTx: number,
    playerTargetTy: number,
    buildings?: BuildingEntity[]
  ): void {
    this.elapsedTime += dt;

    // Tactical Target Selection:
    // Raiders first look to sack isolated caravans, peripheral foundries/watchtowers, or the Acropolis
    let targetTx = playerTargetTx;
    let targetTy = playerTargetTy;

    if (buildings && buildings.length > 0) {
      const targetBuilding = buildings.find(
        b => b.owner === 'player' && b.buildProgress >= 1.0 && (b.defId === 'bronze_foundry' || b.defId === 'granary')
      ) || buildings.find(
        b => b.owner === 'player' && b.defId === 'acropolis' && b.hp > 0
      ) || buildings.find(
        b => b.owner === 'player' && b.hp > 0 && b.defId !== 'cyclopean_slab'
      );
      if (targetBuilding) {
        targetTx = targetBuilding.tx + Math.floor(targetBuilding.def.width / 2);
        targetTy = targetBuilding.ty + Math.floor(targetBuilding.def.height / 2);
      }
    }

    const walkableTarget = this.getWalkableTarget(graph, Math.floor(targetTx), Math.floor(targetTy));

    // Ricalcola il Flow Field periodicamente verso il bersaglio tattico
    if (Math.floor(this.elapsedTime) % 4 === 0 && (!this.flowField.target || this.flowField.target.tx !== walkableTarget.tx || this.flowField.target.ty !== walkableTarget.ty)) {
      this.flowField.compute(graph, walkableTarget);
    }

    // Controlla attivazione forzata immediata dell'assalto finale (es. distruzione accampamenti nemici)
    if (this.forceFinalWave && this.waves.length > 0) {
      this.forceFinalWave = false;
      EventBus.get().emit('advisor:message', {
        speaker: 'zalpa',
        text: 'The enemy coastal blockade camps are ablaze! Enraged by the destruction of their bases, the Sea Peoples Supreme Warlord launches his final desperate assault on the library!',
        isAlert: true
      });
      while (this.waves.length > 0) {
        const wave = this.waves.shift()!;
        this.spawnWave(wave, graph, units, buildings);
      }
    }

    // Controlla attivazione delle ondate
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const wave = this.waves[i];
      if (this.elapsedTime >= wave.triggerTimeSeconds) {
        this.spawnWave(wave, graph, units, buildings);
        this.waves.splice(i, 1);
      }
    }

    // Gestione Spawner periodico degli accampamenti nemici fortificati (War Camps & Barracks)
    if (buildings && buildings.length > 0) {
      const hostileBarracks = buildings.find(b => b.owner === 'sea_peoples' && b.defId === 'barracks' && b.hp > 0);
      const hostileCamp = buildings.find(b => b.owner === 'sea_peoples' && b.defId === 'sea_camp' && b.hp > 0);
      const activeSpawner = hostileBarracks || hostileCamp;

      if (activeSpawner) {
        let timer = this.campSpawnTimers.get(activeSpawner.id);
        if (timer === undefined) {
          // Timer iniziale: prima sortita dopo 85-110 secondi
          timer = 85 + Math.random() * 25;
          this.campSpawnTimers.set(activeSpawner.id, timer);
        } else {
          timer -= dt;
          if (timer <= 0) {
            // Nuova sortita non troppo frequente: ogni 70-95 secondi
            this.campSpawnTimers.set(activeSpawner.id, 70 + Math.random() * 25);
            this.spawnCampRaidingParty(activeSpawner, graph, units, targetTx, targetTy);
          } else {
            this.campSpawnTimers.set(activeSpawner.id, timer);
          }
        }
      }
    }

    // Aggiorna lo stato e il movimento delle navi da sbarco (arrivo dal mare, sbarco, ritirata)
    for (let i = this.landingShips.length - 1; i >= 0; i--) {
      const ship = this.landingShips[i];
      if (ship.state === 'ARRIVING') {
        ship.x += ship.speed * dt;
        ship.tx = ship.x / TILE_SIZE;
        if (ship.x >= ship.targetDockX) {
          ship.x = ship.targetDockX;
          ship.tx = ship.x / TILE_SIZE;
          ship.state = 'UNLOADING';
          ship.gangplankDown = true;
          ship.disembarkTimer = 0.6;
          this.totalShipsLanded++;
          EventBus.get().emit('combat:ship_landed', ship);
          EventBus.get().emit('fx:floating_text', {
            text: 'SHARDANA GALLEY ANCHORED!',
            color: '#ef4444',
            x: ship.x + 40,
            y: ship.y - 30
          });
        }
      } else if (ship.state === 'UNLOADING') {
        ship.disembarkTimer -= dt;
        if (ship.disembarkTimer <= 0) {
          const req = ship.pendingUnits.find(u => u.count > 0);
          if (req) {
            req.count--;
            ship.unitsSpawned++;

            // Find a walkable shoreline/sandbar tile near docking point
            const startScanX = Math.max(1, Math.floor(ship.targetDockX / TILE_SIZE));
            let spawnTx = -1;
            let spawnTy = ship.ty;

            // Search for an unoccupied walkable tile first, then any walkable tile
            const yOffsets = [0, 1, -1, 2, -2, 3, -3];
            for (let x = startScanX; x < Math.min(graph.width - 3, startScanX + 8); x++) {
              for (const yo of yOffsets) {
                const testY = Math.max(1, Math.min(graph.height - 2, ship.ty + yo));
                if (graph.isWalkable(x, testY)) {
                  const isTileOccupied = units.some(u =>
                    u.hp > 0 && Math.hypot(u.x - (x * TILE_SIZE + 24), u.y - (testY * TILE_SIZE + 24)) < 24
                  );
                  if (!isTileOccupied) {
                    spawnTx = x;
                    spawnTy = testY;
                    break;
                  } else if (spawnTx === -1) {
                    spawnTx = x;
                    spawnTy = testY;
                  }
                }
              }
              if (spawnTx !== -1 && !units.some(u => u.hp > 0 && Math.hypot(u.x - (spawnTx * TILE_SIZE + 24), u.y - (spawnTy * TILE_SIZE + 24)) < 24)) {
                break;
              }
            }

            if (spawnTx === -1) {
              spawnTx = Math.min(graph.width - 3, startScanX + 2);
              spawnTy = ship.ty;
            }

            const spawned = new UnitEntity(
              this.nextEntityId++,
              req.type,
              'sea_peoples',
              spawnTx * TILE_SIZE + 24,
              spawnTy * TILE_SIZE + 24
            );
            units.push(spawned);
            if (!this.waveUnitIds.has(ship.waveNum)) {
              this.waveUnitIds.set(ship.waveNum, new Set());
            }
            this.waveUnitIds.get(ship.waveNum)!.add(spawned.id);

            // Give newly spawned raider immediate marching orders towards player target
            const marchPath = AStar.findPath(graph, { tx: spawnTx, ty: spawnTy }, walkableTarget, 2000);
            if (marchPath.length > 1) {
              spawned.path = marchPath.slice(1, 10).map(c => ({
                x: c.tx * TILE_SIZE + 24,
                y: c.ty * TILE_SIZE + 24
              }));
              spawned.state = 'MOVE_TO';
            } else if (buildings) {
              // Direct path to Megaron blocked by walls: find closest player building/wall to attack
              let closestB: BuildingEntity | null = null;
              let closestDist = Infinity;
              for (const b of buildings) {
                if (b.owner === 'player' && b.hp > 0 && b.defId !== 'cyclopean_slab') {
                  const d = Math.hypot(b.centerX - (spawnTx * TILE_SIZE + 24), b.centerY - (spawnTy * TILE_SIZE + 24));
                  if (d < closestDist) {
                    closestDist = d;
                    closestB = b;
                  }
                }
              }
              if (closestB) {
                const bTarget = this.getWalkableTarget(graph, closestB.tx + Math.floor(closestB.def.width / 2), closestB.ty + Math.floor(closestB.def.height / 2));
                const wallPath = AStar.findPath(graph, { tx: spawnTx, ty: spawnTy }, bTarget, 2000);
                if (wallPath.length > 1) {
                  spawned.path = wallPath.slice(1, 10).map(c => ({
                    x: c.tx * TILE_SIZE + 24,
                    y: c.ty * TILE_SIZE + 24
                  }));
                  spawned.state = 'MOVE_TO';
                }
              }
            }

            EventBus.get().emit('fx:floating_text', {
              text: 'RAIDER DISEMBARKS!',
              color: '#f97316',
              x: spawnTx * TILE_SIZE + 24,
              y: spawnTy * TILE_SIZE - 12
            });

            ship.disembarkTimer = 0.75;
          } else {
            // Tutte le unità sono sbarcate: attesa e poi ritirata verso il mare aperto
            ship.departWaitTimer -= dt;
            if (ship.departWaitTimer <= 0) {
              ship.state = 'DEPARTING';
              ship.gangplankDown = false;
              ship.facing = -1; // prua girata a ovest verso il mare aperto
              EventBus.get().emit('fx:floating_text', {
                text: 'GALLEY RETREATS TO SEA!',
                color: '#38bdf8',
                x: ship.x,
                y: ship.y - 30
              });
            }
          }
        }
      } else if (ship.state === 'DEPARTING') {
        ship.x -= ship.speed * dt;
        ship.tx = ship.x / TILE_SIZE;
        if (ship.x <= -200) {
          ship.state = 'COMPLETED';
          this.landingShips.splice(i, 1);
        }
      }
    }

    // Controlla lo stato di completamento di ciascuna ondata attiva
    for (let w = 1; w <= this.totalWavesSpawned; w++) {
      if (!this.waveRepelled.has(w)) {
        const shipPending = this.landingShips.some(
          s => s.waveNum === w && (s.state === 'ARRIVING' || s.state === 'UNLOADING' || s.pendingUnits.some(p => p.count > 0))
        );
        const unitIds = this.waveUnitIds.get(w);
        const unitsAlive = unitIds ? units.some(u => unitIds.has(u.id) && u.hp > 0) : false;

        // Se tutti gli sbarchi sono terminati e tutte le truppe dell'ondata sono state sconfitte
        if (!shipPending && !unitsAlive && unitIds && unitIds.size > 0) {
          this.waveRepelled.add(w);
          EventBus.get().emit('fx:floating_text', {
            text: `ASSAULT WAVE ${w} REPELLED!`,
            color: '#2de0a5',
            x: walkableTarget.tx * TILE_SIZE,
            y: walkableTarget.ty * TILE_SIZE - 40
          });
          EventBus.get().emit('advisor:message', {
            speaker: 'burna_khabir',
            text: `Assault wave ${w} broken! Stand firm before the sacred Megaron!`,
            isAlert: false
          });
        }
      }
    }

    // Applica aggressione attiva e spinta del Flow Field alle unità nemiche
    for (const u of units) {
      if (u.owner === 'sea_peoples' && (u.state === 'IDLE' || u.state === 'MOVE_TO')) {
        // 1. Controlla prima se c'è un'unità del giocatore a distanza di aggro (raggio di 260px ~ 5.5 caselle)
        let nearestPlayerTarget: UnitEntity | BuildingEntity | null = null;
        let nearestDist = 260;

        for (const target of units) {
          if (target.owner === 'player' && target.hp > 0) {
            const d = Math.hypot(target.x - u.x, target.y - u.y);
            if (d < nearestDist) {
              nearestDist = d;
              nearestPlayerTarget = target;
            }
          }
        }

        // Per gli edifici e fortificazioni, estendi il raggio di aggro a 420px (~9 caselle) per evitare che i predoni stazionino davanti alle mura
        if (!nearestPlayerTarget && buildings) {
          let bDist = 420;
          for (const b of buildings) {
            if (b.owner === 'player' && b.hp > 0 && b.defId !== 'cyclopean_slab') {
              const d = Math.hypot(b.centerX - u.x, b.centerY - u.y);
              if (d < bDist) {
                bDist = d;
                nearestPlayerTarget = b;
              }
            }
          }
        }

        if (nearestPlayerTarget) {
          u.targetEntityId = nearestPlayerTarget.id;
          u.state = 'ATTACK_TARGET';
          u.path = [];
          continue;
        }

        // 2. Se non ha nemici immediati e si trova in IDLE, prosegue la marcia verso gli obiettivi
        if (u.state === 'IDLE') {
          const tx = Math.floor(u.x / TILE_SIZE);
          const ty = Math.floor(u.y / TILE_SIZE);
          // Trace flow field forward up to 8 tiles to create a smooth, continuous march
          const path: Array<{ x: number; y: number }> = [];
          let currTx = tx;
          let currTy = ty;

          for (let step = 0; step < 8; step++) {
            const dir = this.flowField.getVectorAt(currTx, currTy);
            if (dir.x === 0 && dir.y === 0) break;
            const stepX = Math.round(dir.x);
            const stepTy = Math.round(dir.y);
            const nextTx = currTx + stepX;
            const nextTy = currTy + stepTy;

            if (nextTx < 0 || !graph.isInBounds(nextTx, nextTy) || !graph.isWalkable(nextTx, nextTy)) break;
            if (nextTx === currTx && nextTy === currTy) break;

            path.push({
              x: nextTx * TILE_SIZE + 24,
              y: nextTy * TILE_SIZE + 24
            });
            currTx = nextTx;
            currTy = nextTy;
          }

          if (path.length > 0) {
            u.path = path;
            u.state = 'MOVE_TO';
          } else {
            // Flow field neutral or stalled: plan direct march towards player target
            const pathCoords = AStar.findPath(graph, { tx, ty }, walkableTarget, 2000);
            if (pathCoords.length > 1) {
              u.path = pathCoords.slice(1, 10).map((c: GridCoord) => ({
                x: c.tx * TILE_SIZE + 24,
                y: c.ty * TILE_SIZE + 24
              }));
              u.state = 'MOVE_TO';
            } else if (buildings) {
              // Direct path blocked by fortifications: seek nearest player building/wall perimeter
              let closestB: BuildingEntity | null = null;
              let closestDist = Infinity;
              for (const b of buildings) {
                if (b.owner === 'player' && b.hp > 0 && b.defId !== 'cyclopean_slab') {
                  const d = Math.hypot(b.centerX - u.x, b.centerY - u.y);
                  if (d < closestDist) {
                    closestDist = d;
                    closestB = b;
                  }
                }
              }
              if (closestB) {
                const bTarget = this.getWalkableTarget(graph, closestB.tx + Math.floor(closestB.def.width / 2), closestB.ty + Math.floor(closestB.def.height / 2));
                const bPath = AStar.findPath(graph, { tx, ty }, bTarget, 2000);
                if (bPath.length > 1) {
                  u.path = bPath.slice(1, 10).map((c: GridCoord) => ({
                    x: c.tx * TILE_SIZE + 24,
                    y: c.ty * TILE_SIZE + 24
                  }));
                  u.state = 'MOVE_TO';
                }
              }
            }
          }
        }
      }
    }
  }

  private spawnWave(
    wave: WaveDefinition,
    graph: GridGraph,
    units: UnitEntity[],
    buildings?: BuildingEntity[]
  ): void {
    this.totalWavesSpawned++;
    EventBus.get().emit('audio:horn_alert');
    if (wave.advisorWarning) {
      EventBus.get().emit('advisor:message', {
        speaker: 'zalpa',
        text: wave.advisorWarning,
        isAlert: true
      });
    }

    // Calcola il punto bersaglio e il punto di sbarco Y lungo la costa ovest:
    // Varia l'approdo mantenendosi nella zona delle costruzioni del giocatore
    let targetTx = Math.floor(graph.width * 0.6);
    let targetTy = Math.floor(graph.height / 2);

    if (buildings && buildings.length > 0) {
      let playerBuildings = buildings.filter(b => b.owner === 'player' && b.defId !== 'cyclopean_slab');
      if (playerBuildings.length === 0) {
        playerBuildings = buildings.filter(b => b.owner === 'player');
      }

      if (playerBuildings.length > 0) {
        const xCoords = playerBuildings.map(b => b.tx + Math.floor(b.def.width / 2));
        const yCoords = playerBuildings.map(b => b.ty + Math.floor(b.def.height / 2));
        targetTx = Math.round(xCoords.reduce((a, b) => a + b, 0) / xCoords.length);

        const minY = Math.min(...yCoords);
        const maxY = Math.max(...yCoords);
        const span = maxY - minY;

        // Alterna l'incursione tra settore nord, settore sud e centro della base
        const waveIndex = this.totalShipsLanded;
        let chosenY: number;
        if (waveIndex % 3 === 0) {
          chosenY = minY + (span > 0 ? Math.random() * 0.3 * span : 0) - Math.floor(Math.random() * 3);
        } else if (waveIndex % 3 === 1) {
          chosenY = maxY - (span > 0 ? Math.random() * 0.3 * span : 0) + Math.floor(Math.random() * 3);
        } else {
          chosenY = minY + Math.random() * Math.max(1, span) + (Math.random() - 0.5) * 4;
        }

        targetTy = Math.round(chosenY);
      }
    }

    // Assicura che la nave resti entro i limiti di mappa navigabili
    targetTy = Math.max(4, Math.min(graph.height - 5, targetTy));

    // Se un'altra nave da sbarco è già ancorata in quella specifica casella, applica offset
    for (const existingShip of this.landingShips) {
      if (Math.abs(existingShip.ty - targetTy) < 4) {
        if (targetTy + 5 <= graph.height - 5) {
          targetTy += 5;
        } else if (targetTy - 5 >= 4) {
          targetTy -= 5;
        }
      }
    }

    if (wave.spawnEdge === 'west' || !wave.spawnEdge) {
      // Find the first walkable shore tile along or adjacent to targetTy that connects to player settlement
      let shoreTx = -1;
      let shoreTy = targetTy;
      const candidateRows = [
        targetTy,
        28, 27, 29, 26, 30, 25, 31, // Prime Sea Gate breach corridors
        targetTy - 1, targetTy + 1,
        targetTy - 2, targetTy + 2,
        targetTy - 3, targetTy + 3,
        targetTy - 4, targetTy + 4,
        14, 42 // Guaranteed tidal causeways in shallows maps
      ];

      for (const row of candidateRows) {
        if (row < 2 || row >= graph.height - 2) continue;
        for (let x = 7; x < Math.min(graph.width - 5, 28); x++) {
          if (graph.isWalkable(x, row)) {
            // Verify path to player settlement actually exists (avoid landing on isolated water-locked reefs)
            const testPath = AStar.findPath(graph, { tx: x, ty: row }, { tx: Math.floor(targetTx), ty: Math.floor(targetTy) }, 2000);
            if (testPath.length > 0) {
              shoreTx = x;
              shoreTy = row;
              break;
            } else if (shoreTx === -1) {
              // Valid walkable beach tile fallback in case of perimeter enclosure
              shoreTx = x;
              shoreTy = row;
            }
          }
        }
        if (shoreTx !== -1 && graph.isWalkable(shoreTx, shoreTy)) break;
      }

      if (shoreTx === -1) {
        // Fallback: search for any walkable tile along the row
        for (let x = 7; x < 28; x++) {
          if (graph.isWalkable(x, targetTy)) {
            shoreTx = x;
            shoreTy = targetTy;
            break;
          }
        }
        if (shoreTx === -1) {
          shoreTx = 8;
          shoreTy = targetTy;
        }
      }

      // Docking X position for the ship: stop immediately at the water-shore margin
      const startX = -150;
      const targetDockX = Math.max(2 * TILE_SIZE, (shoreTx - 1.2) * TILE_SIZE + 24);
      const totalUnits = wave.units.reduce((sum, u) => sum + u.count, 0);

      const ship: LandingShip = {
        id: this.nextEntityId++,
        x: startX,
        y: shoreTy * TILE_SIZE + 24,
        tx: startX / TILE_SIZE,
        ty: shoreTy,
        targetDockX,
        speed: 80,
        waveNum: this.totalWavesSpawned,
        state: 'ARRIVING',
        pendingUnits: wave.units.map(u => ({ type: u.type, count: u.count })),
        totalUnitsCount: totalUnits,
        unitsSpawned: 0,
        disembarkTimer: 0.6,
        departWaitTimer: 1.2,
        facing: 1, // prua a est verso la terraferma
        gangplankDown: false
      };
      this.landingShips.push(ship);

      EventBus.get().emit('fx:floating_text', {
        text: 'SHARDANA SHIP SPOTTED!',
        color: '#f59e0b',
        x: 2 * TILE_SIZE,
        y: targetTy * TILE_SIZE - 20
      });
    } else {
      // Incursione terrestre da altro bordo mappa
      const walkableTarget = this.getWalkableTarget(graph, Math.floor(targetTx), Math.floor(targetTy));
      const edge = wave.spawnEdge || 'north';

      // 1. Raccoglie caselle candidate sul bordo specificato
      const candidateSpawnTiles: GridCoord[] = [];
      if (edge === 'north') {
        for (let y = 1; y <= 4; y++) {
          for (let x = 2; x < graph.width - 2; x++) {
            if (graph.isWalkable(x, y)) {
              candidateSpawnTiles.push({ tx: x, ty: y });
            }
          }
        }
      } else if (edge === 'east') {
        for (let x = graph.width - 2; x >= graph.width - 5; x--) {
          for (let y = 2; y < graph.height - 2; y++) {
            if (graph.isWalkable(x, y)) {
              candidateSpawnTiles.push({ tx: x, ty: y });
            }
          }
        }
      } else if (edge === 'south') {
        for (let y = graph.height - 2; y >= graph.height - 5; y--) {
          for (let x = 2; x < graph.width - 2; x++) {
            if (graph.isWalkable(x, y)) {
              candidateSpawnTiles.push({ tx: x, ty: y });
            }
          }
        }
      } else {
        // sea_coast or western inland edge
        for (let x = 1; x <= 4; x++) {
          for (let y = 2; y < graph.height - 2; y++) {
            if (graph.isWalkable(x, y)) {
              candidateSpawnTiles.push({ tx: x, ty: y });
            }
          }
        }
      }

      // 2. Filtra i punti di spawn che possiedono un percorso verificabile verso il bersaglio
      let validSpawnPoints = candidateSpawnTiles.filter(pt => {
        const testPath = AStar.findPath(graph, pt, walkableTarget, 1500);
        return testPath.length > 0;
      });

      // 3. Fallback: se il bordo è completamente bloccato da scogliere o mura, spawna da un avamposto nemico attivo
      if (validSpawnPoints.length === 0 && buildings) {
        const hostileCamps = buildings.filter(b => b.owner === 'sea_peoples' && b.hp > 0);
        if (hostileCamps.length > 0) {
          let chosenCamp = hostileCamps[0];
          if (edge === 'north') {
            chosenCamp = hostileCamps.reduce((best, b) => (b.ty < best.ty ? b : best), hostileCamps[0]);
          } else if (edge === 'east') {
            chosenCamp = hostileCamps.reduce((best, b) => (b.tx > best.tx ? b : best), hostileCamps[0]);
          } else if (edge === 'south') {
            chosenCamp = hostileCamps.reduce((best, b) => (b.ty > best.ty ? b : best), hostileCamps[0]);
          }

          for (let r = 1; r <= 4; r++) {
            for (let dx = -r; dx <= r; dx++) {
              for (let dy = -r; dy <= r; dy++) {
                const nx = chosenCamp.tx + dx;
                const ny = chosenCamp.ty + dy;
                if (graph.isInBounds(nx, ny) && graph.isWalkable(nx, ny)) {
                  validSpawnPoints.push({ tx: nx, ty: ny });
                }
              }
            }
            if (validSpawnPoints.length >= 6) break;
          }
        }
      }

      // Se ancora nessun punto valido, usa candidateSpawnTiles o centro mappa
      if (validSpawnPoints.length === 0) {
        validSpawnPoints = candidateSpawnTiles.length > 0 ? candidateSpawnTiles : [{ tx: Math.floor(graph.width / 2), ty: 4 }];
      }

      let spawnIndex = 0;
      for (const unitReq of wave.units) {
        for (let c = 0; c < unitReq.count; c++) {
          const pt = validSpawnPoints[spawnIndex % validSpawnPoints.length];
          spawnIndex++;

          // Cerca una casella adiacente libera per evitare sovrapposizioni rigide
          let finalSpawnTx = pt.tx;
          let finalSpawnTy = pt.ty;
          const offsets = [
            { dx: 0, dy: 0 }, { dx: 1, dy: 0 }, { dx: -1, dy: 0 },
            { dx: 0, dy: 1 }, { dx: 0, dy: -1 }, { dx: 1, dy: 1 }, { dx: -1, dy: 1 }
          ];
          for (const off of offsets) {
            const nx = pt.tx + off.dx;
            const ny = pt.ty + off.dy;
            if (graph.isInBounds(nx, ny) && graph.isWalkable(nx, ny)) {
              const occupied = units.some(u => u.hp > 0 && Math.hypot(u.x - (nx * TILE_SIZE + 24), u.y - (ny * TILE_SIZE + 24)) < 20);
              if (!occupied) {
                finalSpawnTx = nx;
                finalSpawnTy = ny;
                break;
              }
            }
          }

          const spawned = new UnitEntity(
            this.nextEntityId++,
            unitReq.type,
            'sea_peoples',
            finalSpawnTx * TILE_SIZE + 24,
            finalSpawnTy * TILE_SIZE + 24
          );
          units.push(spawned);
          if (!this.waveUnitIds.has(this.totalWavesSpawned)) {
            this.waveUnitIds.set(this.totalWavesSpawned, new Set());
          }
          this.waveUnitIds.get(this.totalWavesSpawned)!.add(spawned.id);

          // Ordine immediato di avanzata verso il bersaglio
          const marchPath = AStar.findPath(graph, { tx: finalSpawnTx, ty: finalSpawnTy }, walkableTarget, 2000);
          if (marchPath.length > 1) {
            spawned.path = marchPath.slice(1, 10).map(coord => ({
              x: coord.tx * TILE_SIZE + 24,
              y: coord.ty * TILE_SIZE + 24
            }));
            spawned.state = 'MOVE_TO';
          } else if (buildings) {
            let closestB: BuildingEntity | null = null;
            let closestDist = Infinity;
            for (const b of buildings) {
              if (b.owner === 'player' && b.hp > 0 && b.defId !== 'cyclopean_slab') {
                const d = Math.hypot(b.centerX - (finalSpawnTx * TILE_SIZE + 24), b.centerY - (finalSpawnTy * TILE_SIZE + 24));
                if (d < closestDist) {
                  closestDist = d;
                  closestB = b;
                }
              }
            }
            if (closestB) {
              const bTarget = this.getWalkableTarget(graph, closestB.tx + Math.floor(closestB.def.width / 2), closestB.ty + Math.floor(closestB.def.height / 2));
              const wallPath = AStar.findPath(graph, { tx: finalSpawnTx, ty: finalSpawnTy }, bTarget, 2000);
              if (wallPath.length > 1) {
                spawned.path = wallPath.slice(1, 10).map(coord => ({
                  x: coord.tx * TILE_SIZE + 24,
                  y: coord.ty * TILE_SIZE + 24
                }));
                spawned.state = 'MOVE_TO';
              }
            }
          }
        }
      }

      EventBus.get().emit('fx:floating_text', {
        text: 'OVERLAND RAIDERS ASSAULT!',
        color: '#f97316',
        x: validSpawnPoints[0].tx * TILE_SIZE + 24,
        y: validSpawnPoints[0].ty * TILE_SIZE - 20
      });
    }
  }

  public getRemainingWavesCount(): number {
    return this.waves.length;
  }

  public getTotalWavesCount(): number {
    return this.totalWavesCount;
  }

  public getRepelledWavesCount(): number {
    return this.waveRepelled.size;
  }

  public isAllWavesDefeated(): boolean {
    return this.waves.length === 0 && this.waveRepelled.size >= this.totalWavesCount;
  }

  public isFinalAssaultActive(): boolean {
    return this.waves.length === 0 && this.waveRepelled.size < this.totalWavesCount;
  }

  public getElapsedTime(): number {
    return this.elapsedTime;
  }

  public getNextWaveCountdown(): number | null {
    return this.waves.length > 0
      ? Math.max(0, Math.ceil(this.waves[0].triggerTimeSeconds - this.elapsedTime))
      : null;
  }

  private spawnCampRaidingParty(
    camp: BuildingEntity,
    graph: GridGraph,
    units: UnitEntity[],
    targetTx: number,
    targetTy: number
  ): void {
    // Drappello rapido d'incursione dal villaggio/campo nemico
    const party = [
      'sea_raider',
      'shardana_torchbearer'
    ];

    for (let i = 0; i < party.length; i++) {
      const type = party[i];
      let spawnTx = camp.tx + (i === 0 ? -1 : (i === 1 ? camp.def.width : 1));
      let spawnTy = camp.ty + (i === 2 ? camp.def.height : 1);

      if (!graph.isWalkable(spawnTx, spawnTy)) {
        for (let r = 1; r <= 3; r++) {
          let found = false;
          for (let dx = -r; dx <= r; dx++) {
            for (let dy = -r; dy <= r; dy++) {
              const nx = camp.tx + dx;
              const ny = camp.ty + dy;
              if (graph.isInBounds(nx, ny) && graph.isWalkable(nx, ny)) {
                spawnTx = nx;
                spawnTy = ny;
                found = true;
                break;
              }
            }
            if (found) break;
          }
          if (found) break;
        }
      }

      if (!graph.isInBounds(spawnTx, spawnTy) || !graph.isWalkable(spawnTx, spawnTy)) {
        continue;
      }

      const spawned = new UnitEntity(
        this.nextEntityId++,
        type,
        'sea_peoples',
        spawnTx * TILE_SIZE + 24,
        spawnTy * TILE_SIZE + 24
      );
      units.push(spawned);

      const walkableTarget = this.getWalkableTarget(graph, Math.floor(targetTx), Math.floor(targetTy));
      const marchPath = AStar.findPath(graph, { tx: spawnTx, ty: spawnTy }, walkableTarget, 2000);
      if (marchPath.length > 1) {
        spawned.path = marchPath.slice(1, 10).map(c => ({
          x: c.tx * TILE_SIZE + 24,
          y: c.ty * TILE_SIZE + 24
        }));
        spawned.state = 'MOVE_TO';
      }
    }

    const label = camp.defId === 'barracks' ? 'ENEMY BARRACKS SQUAD DEPLOYED!' : 'WAR CAMP RAIDERS DEPLOYED!';
    EventBus.get().emit('fx:floating_text', {
      text: label,
      color: '#ef4444',
      x: camp.centerX,
      y: camp.centerY - 25
    });
  }

  private getWalkableTarget(graph: GridGraph, tx: number, ty: number): GridCoord {
    if (graph.isInBounds(tx, ty) && graph.isWalkable(tx, ty)) {
      return { tx, ty };
    }
    for (let r = 1; r <= 6; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = tx + dx;
          const ny = ty + dy;
          if (graph.isInBounds(nx, ny) && graph.isWalkable(nx, ny)) {
            return { tx: nx, ty: ny };
          }
        }
      }
    }
    return { tx: Math.max(0, Math.min(graph.width - 1, tx)), ty: Math.max(0, Math.min(graph.height - 1, ty)) };
  }

  public exportSnapshot(): TacticalDirectorSnapshot {
    return {
      waves: this.waves.map(w => ({
        ...w,
        units: w.units.map(u => ({ ...u }))
      })),
      elapsedTime: this.elapsedTime,
      nextEntityId: this.nextEntityId,
      landingShips: this.landingShips.map(s => ({
        ...s,
        pendingUnits: s.pendingUnits.map(p => ({ ...p }))
      })),
      totalShipsLanded: this.totalShipsLanded,
      totalWavesSpawned: this.totalWavesSpawned,
      totalWavesCount: this.totalWavesCount,
      waveUnitIds: Array.from(this.waveUnitIds.entries()).map(([k, set]) => [k, Array.from(set)]),
      waveRepelled: Array.from(this.waveRepelled),
      campSpawnTimers: Array.from(this.campSpawnTimers.entries()),
      forceFinalWave: this.forceFinalWave
    };
  }

  public restoreSnapshot(snap: TacticalDirectorSnapshot): void {
    this.waves = (snap.waves || []).map(w => ({
      ...w,
      units: (w.units || []).map(u => ({ ...u }))
    }));
    this.elapsedTime = snap.elapsedTime ?? 0;
    this.nextEntityId = snap.nextEntityId ?? 10000;
    this.landingShips = (snap.landingShips || []).map(s => ({
      ...s,
      pendingUnits: (s.pendingUnits || []).map(p => ({ ...p }))
    }));
    this.totalShipsLanded = snap.totalShipsLanded ?? 0;
    this.totalWavesSpawned = snap.totalWavesSpawned ?? 0;
    this.totalWavesCount = snap.totalWavesCount ?? this.totalWavesCount;

    this.waveUnitIds.clear();
    if (Array.isArray(snap.waveUnitIds)) {
      for (const [k, ids] of snap.waveUnitIds) {
        this.waveUnitIds.set(k, new Set(ids));
      }
    }

    this.waveRepelled = new Set(Array.isArray(snap.waveRepelled) ? snap.waveRepelled : []);

    this.campSpawnTimers.clear();
    if (Array.isArray(snap.campSpawnTimers)) {
      for (const [k, v] of snap.campSpawnTimers) {
        this.campSpawnTimers.set(k, v);
      }
    }

    this.forceFinalWave = Boolean(snap.forceFinalWave);
    this.flowField.target = null;
  }
}
