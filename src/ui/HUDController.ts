import { EventBus } from '../core/EventBus.ts';
import { ResourcePool, Cost } from '../data/types.ts';
import { BUILDINGS } from '../data/buildings.ts';
import { UNITS } from '../data/units.ts';
import { UnitEntity } from '../entities/UnitEntity.ts';
import { BuildingEntity } from '../entities/BuildingEntity.ts';
import { Camera2D } from '../engine/camera/Camera2D.ts';
import { SVGAProceduralBank } from '../engine/rendering/SVGAProceduralBank.ts';
import { TILE_SIZE } from '../data/terrain.ts';
import { ObjectiveProgress } from '../campaign/ObjectiveManager.ts';

export class HUDController {
  private resCopperEl!: HTMLElement;
  private resTinEl!: HTMLElement;
  private resStoneEl!: HTMLElement;
  private resTimberEl!: HTMLElement;
  private resIronEl!: HTMLElement;
  private resGrainEl!: HTMLElement;
  private resSupplyEl!: HTMLElement;

  private capCopperEl: HTMLElement | null = null;
  private capTinEl: HTMLElement | null = null;
  private capStoneEl: HTMLElement | null = null;
  private capTimberEl: HTMLElement | null = null;
  private capIronEl: HTMLElement | null = null;
  private capGrainEl: HTMLElement | null = null;

  private barCopperEl: HTMLElement | null = null;
  private barTinEl: HTMLElement | null = null;
  private barStoneEl: HTMLElement | null = null;
  private barTimberEl: HTMLElement | null = null;
  private barIronEl: HTMLElement | null = null;
  private barGrainEl: HTMLElement | null = null;
  private barSupplyEl: HTMLElement | null = null;

  private advisorPortraitEl!: HTMLImageElement | HTMLDivElement;
  private advisorTextEl!: HTMLElement;

  private objectivesListEl: HTMLElement | null = null;
  private trackerTimerEl: HTMLElement | null = null;

  private inspectorPanelEl!: HTMLElement;
  private inspectorNameEl!: HTMLElement;
  private inspectorDescEl!: HTMLElement;
  private inspectorHpFillEl!: HTMLElement;

  private buildPanelTitleEl: HTMLElement | null = null;
  private buildItemsContainerEl: HTMLElement | null = null;

  private minimapCanvas!: HTMLCanvasElement;
  private minimapCtx!: CanvasRenderingContext2D;

  public onSelectBuildItem?: (defId: string) => void;
  public onTrainUnit?: (unitDefId: string) => void;
  public onSelectUnitCommand?: (cmd: 'move' | 'stop' | 'attack' | 'harvest') => void;
  public onAssignHarvest?: () => void;

  private unlockedBuildings: string[] = [];
  private unlockedUnits: string[] = [];

  constructor() {
    this.cacheDOMElements();
    this.setupListeners();
    this.renderDefaultBuildPanel();
  }

  private cacheDOMElements(): void {
    this.resCopperEl = document.getElementById('val-copper')!;
    this.resTinEl = document.getElementById('val-tin')!;
    this.resStoneEl = document.getElementById('val-stone')!;
    this.resTimberEl = document.getElementById('val-timber')!;
    this.resIronEl = document.getElementById('val-iron')!;
    this.resGrainEl = document.getElementById('val-grain')!;
    this.resSupplyEl = document.getElementById('val-supply')!;

    this.capCopperEl = document.getElementById('cap-copper');
    this.capTinEl = document.getElementById('cap-tin');
    this.capStoneEl = document.getElementById('cap-stone');
    this.capTimberEl = document.getElementById('cap-timber');
    this.capIronEl = document.getElementById('cap-iron');
    this.capGrainEl = document.getElementById('cap-grain');

    this.barCopperEl = document.getElementById('bar-copper');
    this.barTinEl = document.getElementById('bar-tin');
    this.barStoneEl = document.getElementById('bar-stone');
    this.barTimberEl = document.getElementById('bar-timber');
    this.barIronEl = document.getElementById('bar-iron');
    this.barGrainEl = document.getElementById('bar-grain');
    this.barSupplyEl = document.getElementById('bar-supply');

    this.advisorPortraitEl = document.getElementById('advisor-portrait')! as HTMLImageElement;
    this.advisorTextEl = document.getElementById('advisor-text')!;

    this.inspectorPanelEl = document.getElementById('inspector-panel')!;
    this.inspectorNameEl = document.getElementById('inspector-name')!;
    this.inspectorDescEl = document.getElementById('inspector-desc')!;
    this.inspectorHpFillEl = document.getElementById('inspector-hp-fill')!;

    this.buildPanelTitleEl = document.getElementById('build-panel-title');
    this.buildItemsContainerEl = document.getElementById('build-items-container');

    this.minimapCanvas = document.getElementById('minimap-canvas')! as HTMLCanvasElement;
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;

    this.objectivesListEl = document.getElementById('objectives-list');
    this.trackerTimerEl = document.getElementById('tracker-wave-timer');
  }

  private setupListeners(): void {
    const bus = EventBus.get();

    bus.on('objectives:updated', (objs: ObjectiveProgress[]) => {
      this.updateObjectives(objs);
    });

    let latestRes: ResourcePool = { copper: 400, tin: 100, iron: 0, grain: 200, stone: 150, timber: 150 };
    let latestMax: Record<string, number> = { copper: 500, tin: 500, iron: 500, grain: 500, stone: 500, timber: 500 };

    const updateDisplay = () => {
      const format = (
        cur: number,
        max: number,
        valEl: HTMLElement | null,
        capEl: HTMLElement | null,
        barEl: HTMLElement | null,
        baseColor: string
      ) => {
        const val = Math.floor(cur);
        const safeMax = Math.max(1, max);
        const ratio = Math.min(1.0, cur / safeMax);
        const pct = Math.floor(ratio * 100);
        const isFull = cur >= max;
        const isNearFull = ratio >= 0.85;

        if (valEl) {
          valEl.textContent = `${val} / ${max}`;
          if (isFull) {
            valEl.style.color = '#ef4444';
            valEl.title = `STORAGE FULL (${val}/${max})! Build a Granary or Foundry to expand.`;
          } else if (isNearFull) {
            valEl.style.color = '#fbbf24';
            valEl.title = `Stockpile nearing maximum capacity (${pct}% - ${val}/${max})!`;
          } else {
            valEl.style.color = baseColor;
            valEl.title = `Stockpile: ${val} / Max Capacity: ${max} (${pct}%)`;
          }
        }

        if (capEl) {
          capEl.textContent = `${pct}%`;
          capEl.style.color = isFull ? '#ef4444' : (isNearFull ? '#fbbf24' : '#8c7d6b');
        }

        if (barEl) {
          barEl.style.width = `${pct}%`;
          barEl.style.backgroundColor = isFull ? '#ef4444' : (isNearFull ? '#fbbf24' : baseColor);
        }
      };

      format(latestRes.copper, latestMax.copper, this.resCopperEl, this.capCopperEl, this.barCopperEl, '#2de0a5');
      format(latestRes.tin, latestMax.tin, this.resTinEl, this.capTinEl, this.barTinEl, '#c0c6cc');
      format(latestRes.stone, latestMax.stone, this.resStoneEl, this.capStoneEl, this.barStoneEl, '#e2e8f0');
      format(latestRes.timber, latestMax.timber, this.resTimberEl, this.capTimberEl, this.barTimberEl, '#f59e0b');
      format(latestRes.iron, latestMax.iron, this.resIronEl, this.capIronEl, this.barIronEl, '#e07a5f');
      format(latestRes.grain, latestMax.grain, this.resGrainEl, this.capGrainEl, this.barGrainEl, '#ffd166');
    };

    bus.on('economy:changed', (res: ResourcePool) => {
      latestRes = res;
      updateDisplay();
    });

    bus.on('economy:storage_changed', (storage: Record<string, number>) => {
      latestMax = storage;
      updateDisplay();
    });

    bus.on('economy:supply_changed', (data: { max: number; used: number }) => {
      if (this.resSupplyEl) this.resSupplyEl.textContent = `${data.used}/${data.max}`;
      if (this.barSupplyEl) {
        const sPct = Math.min(100, Math.floor((data.used / Math.max(1, data.max)) * 100));
        this.barSupplyEl.style.width = `${sPct}%`;
        this.barSupplyEl.style.backgroundColor = data.used >= data.max ? '#ef4444' : '#fbbf24';
      }
    });

    bus.on('advisor:message', (data: { speaker: string; text: string; isAlert?: boolean }) => {
      if (this.advisorTextEl) {
        this.advisorTextEl.textContent = data.text;
        this.advisorTextEl.style.color = data.isAlert ? '#ff5555' : '#f7e6b5';
      }
      if (this.advisorPortraitEl) {
        const portraitCanvas = SVGAProceduralBank.advisorPortraits.get(data.speaker);
        if (portraitCanvas) {
          this.advisorPortraitEl.innerHTML = '';
          const img = document.createElement('img');
          img.src = portraitCanvas.toDataURL();
          img.style.width = '100%';
          img.style.height = '100%';
          img.style.objectFit = 'cover';
          this.advisorPortraitEl.appendChild(img);
        } else {
          this.advisorPortraitEl.textContent = data.speaker === 'zalpa' ? 'ZA' : (data.speaker === 'tarkhunta' ? 'TA' : 'BK');
        }
      }
    });
  }

  public formatCostHtml(cost: Cost): string {
    const parts: string[] = [];
    if (cost.copper) parts.push(`<span style="color: #2de0a5;">${cost.copper} Cop</span>`);
    if (cost.tin) parts.push(`<span style="color: #c0c6cc;">${cost.tin} Tin</span>`);
    if (cost.stone) parts.push(`<span style="color: #e2e8f0;">${cost.stone} Stn</span>`);
    if (cost.timber) parts.push(`<span style="color: #f59e0b;">${cost.timber} Tmb</span>`);
    if (cost.iron) parts.push(`<span style="color: #e07a5f;">${cost.iron} Irn</span>`);
    if (cost.grain) parts.push(`<span style="color: #ffd166;">${cost.grain} Grn</span>`);
    return parts.join(' · ') || '<span style="color: #a3e635;">Free</span>';
  }

  public formatCostTooltip(cost: Cost): string {
    const parts: string[] = [];
    if (cost.copper) parts.push(`${cost.copper} Copper`);
    if (cost.tin) parts.push(`${cost.tin} Tin`);
    if (cost.stone) parts.push(`${cost.stone} Stone`);
    if (cost.timber) parts.push(`${cost.timber} Timber`);
    if (cost.iron) parts.push(`${cost.iron} Iron`);
    if (cost.grain) parts.push(`${cost.grain} Grain`);
    return parts.join(', ') || 'Free';
  }

  public setUnlockedBuildings(buildings: string[]): void {
    this.unlockedBuildings = buildings;
  }

  public setUnlockedUnits(units: string[]): void {
    this.unlockedUnits = units;
  }

  public renderDefaultBuildPanel(buildingToPlace: string | null = null): void {
    if (this.buildPanelTitleEl) {
      this.buildPanelTitleEl.textContent = 'Cyclopean Works & Construction';
    }
    if (!this.buildItemsContainerEl) return;
    this.buildItemsContainerEl.innerHTML = '';

    const buildingEntries = Object.entries(BUILDINGS).filter(([id]) => {
      if (id === 'acropolis' || id === 'lion_den') return false;
      if (this.unlockedBuildings.length > 0) {
        return this.unlockedBuildings.includes(id);
      }
      return true;
    });

    for (const [id, def] of buildingEntries) {
      const btn = document.createElement('button');
      btn.className = `svga-btn build-btn ${buildingToPlace === id ? 'active' : ''}`;
      const costHtml = this.formatCostHtml(def.cost);
      const costText = this.formatCostTooltip(def.cost);
      btn.title = `${def.name} (${costText}) - ${def.description}`;

      btn.innerHTML = `
        <div style="font-weight: bold; font-size: 11px;">${def.name}</div>
        <div style="font-size: 10px; margin-top: 2px;">${costHtml}</div>
      `;

      btn.onclick = () => {
        EventBus.get().emit('audio:click');
        if (this.onSelectBuildItem) {
          this.onSelectBuildItem(id);
        }
      };
      this.buildItemsContainerEl.appendChild(btn);
    }

    const tipBox = document.createElement('div');
    tipBox.style.cssText = 'grid-column: 1 / -1; margin-top: 8px; font-size: 10px; color: #ffd166; text-align: center; border-top: 1px solid #4a3e33; padding-top: 6px; line-height: 1.3; width: 100%; box-sizing: border-box;';
    tipBox.innerHTML = '💡 <em>Click a building above to construct, or select the <strong>Militia Barracks</strong> to recruit Highland Skirmishers & infantry.</em>';
    this.buildItemsContainerEl.appendChild(tipBox);
  }

  public populateBuildMenu(unlockedBuildings?: string[]): void {
    if (unlockedBuildings) {
      this.unlockedBuildings = unlockedBuildings;
    }
    this.renderDefaultBuildPanel();
  }

  public updateInspector(
    selectedUnit: UnitEntity | null,
    selectedBuilding: BuildingEntity | null,
    selectedVein?: { name: string; type: string; current: number; max: number; tx?: number; ty?: number } | null
  ): void {
    this.updateSelection(
      selectedUnit ? [selectedUnit] : [],
      selectedBuilding,
      selectedVein,
      'move',
      null
    );
  }

  public updateSelection(
    selectedUnits: UnitEntity[],
    selectedBuilding: BuildingEntity | null,
    selectedVein?: { name: string; type: string; current: number; max: number; tx?: number; ty?: number } | null,
    activeUnitCommand: 'move' | 'stop' | 'attack' | 'harvest' = 'move',
    buildingToPlace: string | null = null
  ): void {
    const actionsBox = document.getElementById('inspector-actions');
    if (actionsBox) actionsBox.innerHTML = '';
    this.inspectorHpFillEl.style.backgroundColor = '';
    if (this.inspectorHpFillEl.parentElement) {
      this.inspectorHpFillEl.parentElement.style.display = '';
    }

    // ==========================================
    // 1. INSPECTOR PANEL (Top info card)
    // ==========================================
    if (selectedUnits.length > 0) {
      this.inspectorPanelEl.style.display = 'flex';
      if (selectedUnits.length === 1) {
        const u = selectedUnits[0];
        this.inspectorNameEl.textContent = u.def.name;
        let desc = u.def.description;
        if (u.def.category === 'worker') {
          const cType = (u.currentCargoType || 'cargo').toUpperCase();
          if (u.state === 'WAITING_STORAGE') {
            desc += `\n[WAITING FOR STORAGE - Baskets Full: ${u.currentCargoAmount} ${cType}]`;
          } else if (u.state === 'HARVESTING') {
            desc += `\n[HARVESTING ${cType} - Baskets: ${u.currentCargoAmount}/${u.def.cargoCapacity || 120}]`;
          } else if (u.state === 'RETURN_CARGO') {
            desc += `\n[HAULING TO DEPOT: ${u.currentCargoAmount} ${cType}]`;
          }
        }
        this.inspectorDescEl.textContent = desc;
        const hpPct = Math.max(0, Math.min(100, (u.hp / u.maxHp) * 100));
        this.inspectorHpFillEl.style.width = `${hpPct}%`;
      } else {
        this.inspectorNameEl.textContent = `${selectedUnits.length} Units Selected`;
        const counts: Record<string, number> = {};
        let totalHp = 0;
        let totalMaxHp = 0;
        for (const u of selectedUnits) {
          counts[u.def.name] = (counts[u.def.name] || 0) + 1;
          totalHp += u.hp;
          totalMaxHp += u.maxHp;
        }
        const summary = Object.entries(counts).map(([name, count]) => `${count}x ${name}`).join(', ');
        this.inspectorDescEl.textContent = `Regiment Formation: ${summary}`;
        const hpPct = Math.max(0, Math.min(100, (totalHp / Math.max(1, totalMaxHp)) * 100));
        this.inspectorHpFillEl.style.width = `${hpPct}%`;
      }
    } else if (selectedBuilding) {
      this.inspectorPanelEl.style.display = 'flex';
      this.inspectorNameEl.textContent = selectedBuilding.customName || selectedBuilding.def.name;
      const isUnderConstruction = selectedBuilding.buildProgress < 1.0;
      if (isUnderConstruction) {
        const buildPct = Math.floor(selectedBuilding.buildProgress * 100);
        this.inspectorDescEl.textContent = `[Under Construction ${buildPct}%] Cedar frames lashed and cyclopean megaliths being placed.`;
      } else {
        this.inspectorDescEl.textContent = selectedBuilding.customDescription || selectedBuilding.def.description;
        if (selectedBuilding.isSpawnBlocked) {
          this.inspectorDescEl.textContent += '\n[EXIT BLOCKED - Clear surrounding space to deploy units]';
        }
      }
      if (selectedBuilding.def.indestructible || selectedBuilding.defId === 'lion_den') {
        this.inspectorDescEl.textContent += '\n[NATURAL CAVERN: Indestructible - Only the lion can be slain]';
        if (this.inspectorHpFillEl.parentElement) {
          this.inspectorHpFillEl.parentElement.style.display = 'none';
        }
      } else {
        const hpPct = Math.max(0, Math.min(100, (selectedBuilding.hp / selectedBuilding.maxHp) * 100));
        this.inspectorHpFillEl.style.width = `${hpPct}%`;
      }
    } else if (selectedVein) {
      this.inspectorPanelEl.style.display = 'flex';
      this.inspectorNameEl.textContent = selectedVein.name;
      const typeLabel = selectedVein.type === 'copper' ? 'Copper [Cop]' :
                        (selectedVein.type === 'tin' ? 'Tin [Tin]' :
                        (selectedVein.type === 'timber' ? 'Timber [Tmb]' :
                        (selectedVein.type === 'stone' ? 'Stone [Stn]' : 'Iron [Irn]')));
      this.inspectorDescEl.textContent = `Mineral reserve: ${Math.floor(selectedVein.current)} / ${selectedVein.max} ${typeLabel}. Gathered by Donkey Caravans.`;
      const pct = Math.max(0, Math.min(100, (selectedVein.current / selectedVein.max) * 100));
      this.inspectorHpFillEl.style.width = `${pct}%`;
      this.inspectorHpFillEl.style.backgroundColor = selectedVein.type === 'copper' ? '#2de0a5' :
                                                   (selectedVein.type === 'tin' ? '#c0c6cc' :
                                                   (selectedVein.type === 'timber' ? '#f59e0b' : '#e2e8f0'));
    } else {
      this.inspectorPanelEl.style.display = 'none';
    }

    // ==========================================
    // 2. CYCLOPEAN WORKS & FORGE (Contextual action panel)
    // ==========================================
    if (!this.buildItemsContainerEl) return;
    this.buildItemsContainerEl.innerHTML = '';

    if (selectedUnits.length > 0) {
      // ------------------------------------------
      // CASE A: UNIT SELECTED -> COMMANDS PALETTE (2 COLUMNS)
      // ------------------------------------------
      if (this.buildPanelTitleEl) {
        this.buildPanelTitleEl.textContent = selectedUnits.length === 1 ?
          `Orders: ${selectedUnits[0].def.name}` :
          `Orders: ${selectedUnits.length} Units`;
      }

      const hasWorker = selectedUnits.some(u => u.owner === 'player' && (u.def.category === 'worker' || !!u.def.cargoCapacity));

      // 1. Move Button (Default Active)
      const moveBtn = document.createElement('button');
      moveBtn.className = `svga-btn unit-cmd-btn ${activeUnitCommand === 'move' ? 'active' : ''}`;
      moveBtn.innerHTML = `
        <span class="cmd-icon">🚶</span>
        <span class="cmd-label">Move</span>
        <span class="cmd-sub">${activeUnitCommand === 'move' ? 'ACTIVE (Default)' : 'Reposition'}</span>
      `;
      moveBtn.onclick = () => {
        if (this.onSelectUnitCommand) this.onSelectUnitCommand('move');
      };
      this.buildItemsContainerEl.appendChild(moveBtn);

      // 2. Stop Button
      const stopBtn = document.createElement('button');
      stopBtn.className = `svga-btn unit-cmd-btn ${activeUnitCommand === 'stop' ? 'active' : ''}`;
      stopBtn.innerHTML = `
        <span class="cmd-icon">🛑</span>
        <span class="cmd-label">Halt</span>
        <span class="cmd-sub">${activeUnitCommand === 'stop' ? 'ACTIVE' : 'Instant Stop'}</span>
      `;
      stopBtn.onclick = () => {
        if (this.onSelectUnitCommand) this.onSelectUnitCommand('stop');
      };
      this.buildItemsContainerEl.appendChild(stopBtn);

      // 3. Attack Button
      const attackBtn = document.createElement('button');
      attackBtn.className = `svga-btn unit-cmd-btn ${activeUnitCommand === 'attack' ? 'active' : ''}`;
      attackBtn.innerHTML = `
        <span class="cmd-icon">⚔️</span>
        <span class="cmd-label">Attack</span>
        <span class="cmd-sub">${activeUnitCommand === 'attack' ? 'ACTIVE' : 'Engage'}</span>
      `;
      attackBtn.onclick = () => {
        if (this.onSelectUnitCommand) this.onSelectUnitCommand('attack');
      };
      this.buildItemsContainerEl.appendChild(attackBtn);

      // 4. Harvest Button (only if worker) or Guard Button
      if (hasWorker) {
        const harvestBtn = document.createElement('button');
        harvestBtn.className = `svga-btn unit-cmd-btn ${activeUnitCommand === 'harvest' ? 'active' : ''}`;
        harvestBtn.innerHTML = `
          <span class="cmd-icon">⛏️</span>
          <span class="cmd-label">Harvest</span>
          <span class="cmd-sub">${activeUnitCommand === 'harvest' ? 'ACTIVE' : 'Gather'}</span>
        `;
        harvestBtn.onclick = () => {
          if (this.onSelectUnitCommand) this.onSelectUnitCommand('harvest');
        };
        this.buildItemsContainerEl.appendChild(harvestBtn);
      } else {
        const guardBtn = document.createElement('button');
        guardBtn.className = 'svga-btn unit-cmd-btn';
        guardBtn.style.opacity = '0.5';
        guardBtn.title = 'Troops automatically stand guard and engage visible hostiles';
        guardBtn.innerHTML = `
          <span class="cmd-icon">🛡️</span>
          <span class="cmd-label">Guard</span>
          <span class="cmd-sub">Automatic</span>
        `;
        this.buildItemsContainerEl.appendChild(guardBtn);
      }

      // Helpful context prompt (full-width spanning both columns)
      const hintDiv = document.createElement('div');
      hintDiv.style.cssText = 'grid-column: 1 / -1; margin-top: 8px; font-size: 10px; color: #ffd166; text-align: center; border-top: 1px solid #4a3e33; padding-top: 6px; line-height: 1.3; width: 100%; box-sizing: border-box;';
      if (activeUnitCommand === 'move') {
        hintDiv.innerHTML = '👉 <strong>Move Active:</strong> Left-click or right-click terrain to march.';
      } else if (activeUnitCommand === 'attack') {
        hintDiv.innerHTML = '⚔️ <strong>Attack Active:</strong> Click an enemy or ground to assault.';
      } else if (activeUnitCommand === 'harvest') {
        hintDiv.innerHTML = '⛏️ <strong>Harvest Active:</strong> Click an ore vein or cedar tree to gather.';
      } else if (activeUnitCommand === 'stop') {
        hintDiv.innerHTML = '🛑 <strong>Halted:</strong> Unit holding ground. Awaiting orders.';
      } else {
        hintDiv.textContent = 'Issue a command to the regiment.';
      }
      this.buildItemsContainerEl.appendChild(hintDiv);

    } else if (selectedBuilding) {
      // ------------------------------------------
      // CASE B: BUILDING SELECTED
      // ------------------------------------------
      const isUnderConstruction = selectedBuilding.buildProgress < 1.0;

      if (selectedBuilding.defId === 'acropolis') {
        // MEGARON IS SELECTED -> FULL CIVIC WORKS & CITADEL RECRUITMENT IN TWO COLUMNS
        if (this.buildPanelTitleEl) {
          this.buildPanelTitleEl.textContent = 'Megaron — Civic Works & Production';
        }

        // Section 1: Civic Constructions (Unlocked Buildings in 2 COLUMNS)
        const secHeader = document.createElement('div');
        secHeader.className = 'panel-section-header';
        secHeader.textContent = 'Cyclopean Works (Construct)';
        this.buildItemsContainerEl.appendChild(secHeader);

        const buildingEntries = Object.entries(BUILDINGS).filter(([id]) => {
          if (id === 'acropolis' || id === 'lion_den') return false;
          if (this.unlockedBuildings.length > 0) {
            return this.unlockedBuildings.includes(id);
          }
          return true;
        });

        // Append building buttons directly into #build-items-container (2-column CSS grid)
        for (const [id, def] of buildingEntries) {
          const btn = document.createElement('button');
          btn.className = `svga-btn build-btn ${buildingToPlace === id ? 'active' : ''}`;
          const costHtml = this.formatCostHtml(def.cost);
          const costText = this.formatCostTooltip(def.cost);
          btn.title = `${def.name} (${costText}) - ${def.description}`;

          btn.innerHTML = `
            <div style="font-weight: bold; font-size: 11px;">${def.name}</div>
            <div style="font-size: 10px; margin-top: 2px;">${costHtml}</div>
          `;

          btn.onclick = () => {
            EventBus.get().emit('audio:click');
            if (this.onSelectBuildItem) {
              this.onSelectBuildItem(id);
            }
          };

          this.buildItemsContainerEl.appendChild(btn);
        }

        // Section 2: Citadel Training (Donkey Caravans)
        if (selectedBuilding.def.producesUnits && selectedBuilding.def.producesUnits.length > 0) {
          const trainHeader = document.createElement('div');
          trainHeader.className = 'panel-section-header';
          trainHeader.textContent = 'Citadel Training';
          this.buildItemsContainerEl.appendChild(trainHeader);

          this.renderBuildingUnitRecruitment(selectedBuilding, isUnderConstruction);
        }

      } else {
        // OTHER BUILDING SELECTED (Barracks, Foundry, Granary, etc.)
        // NO BUILDING CONSTRUCTION LIST! Only specific building actions & training!
        if (this.buildPanelTitleEl) {
          this.buildPanelTitleEl.textContent = selectedBuilding.def.name;
        }

        if (isUnderConstruction) {
          const buildPct = Math.floor(selectedBuilding.buildProgress * 100);
          const progBox = document.createElement('div');
          progBox.style.cssText = 'grid-column: 1 / -1; padding: 8px; background: #1c140e; border: 1px solid #78350f; border-radius: 3px; width: 100%; box-sizing: border-box; margin-bottom: 8px;';
          progBox.innerHTML = `
            <div style="display: flex; justify-content: space-between; font-size: 11px; color: #fbbf24; font-weight: bold;">
              <span>Work in progress...</span>
              <span>${buildPct}%</span>
            </div>
            <div style="width: 100%; height: 6px; background: #332211; margin-top: 4px; border: 1px solid #553311; border-radius: 1px; overflow: hidden;">
              <div style="width: ${buildPct}%; height: 100%; background: #f59e0b;"></div>
            </div>
          `;
          this.buildItemsContainerEl.appendChild(progBox);
        }

        if (selectedBuilding.owner === 'player' && selectedBuilding.def.producesUnits && selectedBuilding.def.producesUnits.length > 0) {
          const trainHeader = document.createElement('div');
          trainHeader.className = 'panel-section-header';
          trainHeader.textContent = 'Troop Training';
          this.buildItemsContainerEl.appendChild(trainHeader);

          this.renderBuildingUnitRecruitment(selectedBuilding, isUnderConstruction);
        } else {
          // Building without units (e.g. Granary, Tower, Wall)
          const infoBox = document.createElement('div');
          infoBox.style.cssText = 'grid-column: 1 / -1; padding: 8px; font-size: 11px; color: #d6cbbf; background: rgba(22, 17, 13, 0.4); border: 1px solid #4a3e33; border-radius: 3px; line-height: 1.4; width: 100%; box-sizing: border-box;';
          if (selectedBuilding.defId === 'granary') {
            infoBox.innerHTML = '🌾 <strong>Royal Granary:</strong> Expands grain stockpile capacity to 1200 units to support a large standing army.';
          } else if (selectedBuilding.defId === 'bronze_foundry') {
            infoBox.innerHTML = '🔥 <strong>Bronze Foundry:</strong> Smelts copper and tin into bronze armaments, expanding metal storage capacity to 1500.';
          } else if (selectedBuilding.defId === 'iron_bastion') {
            infoBox.innerHTML = '🛡️ <strong>Iron Bastion:</strong> Heavy fortified fortress redoubt with a long-range torsion ballista to repel invaders.';
          } else if (selectedBuilding.defId === 'sentry_tower') {
            infoBox.innerHTML = '🏹 <strong>Sentry Tower:</strong> Archer garrison that automatically fires arrows upon hostile threats.';
          } else if (selectedBuilding.defId === 'cyclopean_slab') {
            infoBox.innerHTML = '🧱 <strong>Cyclopean Rampart:</strong> Massive ashlar stone fortification that blocks invaders.';
          } else {
            infoBox.textContent = selectedBuilding.def.description;
          }
          this.buildItemsContainerEl.appendChild(infoBox);
        }
      }

    } else if (selectedVein) {
      // ------------------------------------------
      // CASE C: RESOURCE VEIN SELECTED
      // ------------------------------------------
      if (this.buildPanelTitleEl) {
        this.buildPanelTitleEl.textContent = 'Natural Resource';
      }

      const resBox = document.createElement('div');
      resBox.style.cssText = 'grid-column: 1 / -1; padding: 8px; background: rgba(22, 17, 13, 0.6); border: 1px solid #4a3e33; border-radius: 3px; font-size: 11px; line-height: 1.4; width: 100%; box-sizing: border-box;';
      resBox.innerHTML = `
        <div style="font-weight: bold; color: #ffd166; font-size: 12px; margin-bottom: 4px;">${selectedVein.name}</div>
        <div style="color: #b5a691; margin-bottom: 8px;">Estimated Reserve: <strong style="color: #ffffff;">${Math.floor(selectedVein.current)} / ${selectedVein.max}</strong></div>
      `;

      const harvestBtn = document.createElement('button');
      harvestBtn.className = 'svga-btn';
      harvestBtn.style.cssText = 'width: 100%; height: 36px; font-weight: bold; font-size: 11px;';
      harvestBtn.textContent = '⛏️ Dispatch Caravan to Harvest';
      harvestBtn.onclick = () => {
        if (this.onAssignHarvest) this.onAssignHarvest();
      };
      resBox.appendChild(harvestBtn);

      this.buildItemsContainerEl.appendChild(resBox);

    } else {
      // ------------------------------------------
      // CASE D: NOTHING SELECTED -> DEFAULT BUILD PANEL
      // ------------------------------------------
      this.renderDefaultBuildPanel(buildingToPlace);
    }
  }

  private renderBuildingUnitRecruitment(selectedBuilding: BuildingEntity, isUnderConstruction: boolean): void {
    if (!this.buildItemsContainerEl || !selectedBuilding.def.producesUnits) return;

    const isSpawnBlocked = !isUnderConstruction && selectedBuilding.isSpawnBlocked;

    if (isSpawnBlocked) {
      const blockedBanner = document.createElement('div');
      blockedBanner.style.cssText = 'grid-column: 1 / -1; padding: 5px 7px; margin-bottom: 4px; background: rgba(127, 29, 29, 0.55); border: 1px solid #ef4444; border-radius: 2px; font-size: 10px; color: #fecaca; line-height: 1.3; width: 100%; box-sizing: border-box;';
      blockedBanner.innerHTML = '<strong>⚠ Exit Blocked:</strong> Structure is surrounded. Clear adjacent space to deploy or train units.';
      this.buildItemsContainerEl.appendChild(blockedBanner);
    }

    for (const uId of selectedBuilding.def.producesUnits) {
      const uDef = UNITS[uId];
      if (!uDef) continue;
      if (uDef.unlockEra === 'early_iron') continue;
      if (this.unlockedUnits.length > 0 && !this.unlockedUnits.includes(uId)) continue;

      const uCostHtml = this.formatCostHtml(uDef.cost);
      const uCostText = this.formatCostTooltip(uDef.cost);
      const shortName = uId === 'spear_militia' ? 'Spearman' :
                        (uId === 'skirmisher' ? 'Slinger' :
                        (uId === 'highland_skirmisher' ? 'Highlander' :
                        (uId === 'composite_bowman' ? 'Bowman' :
                        (uId === 'bronze_swordsman' ? 'Khopesh' :
                        (uId === 'black_blade_warrior' ? 'Black Blade' :
                        (uId === 'iron_phalangite' ? 'Phalangite' :
                        (uId === 'iron_champion' ? 'Champion' :
                        (uId === 'war_chariot' ? 'War Chariot' :
                        (uId === 'donkey_caravan' ? 'Caravan' : uDef.name.split(' ')[0])))))))));

      const trainBtn = document.createElement('button');
      trainBtn.className = 'svga-btn build-btn';
      trainBtn.style.cssText = selectedBuilding.def.producesUnits.length === 1 ? 'grid-column: 1 / -1; width: 100%;' : '';
      const trainSeconds = uDef.trainTime || 5;
      const isDisabled = isUnderConstruction || isSpawnBlocked;
      trainBtn.title = isUnderConstruction ?
        `Cannot train during construction (${Math.floor(selectedBuilding.buildProgress * 100)}%)` :
        (isSpawnBlocked ?
          `Cannot train: ${selectedBuilding.def.name} exit is completely blocked` :
          `Train ${uDef.name} (${uCostText}, Supply: ${uDef.supplyCost}, Time: ${trainSeconds}s) - ${uDef.description}`);
      if (isDisabled) {
        trainBtn.style.opacity = '0.5';
        trainBtn.style.cursor = 'not-allowed';
      }
      trainBtn.innerHTML = `
        <div style="font-weight: bold; font-size: 11px;">Train ${shortName}</div>
        <div style="font-size: 9px; color: #fbbf24;">(${trainSeconds}s, Pop: ${uDef.supplyCost})</div>
        <div style="font-size: 9px; margin-top: 2px;">${uCostHtml}</div>
      `;
      trainBtn.onclick = () => {
        if (isUnderConstruction) {
          EventBus.get().emit('advisor:message', {
            speaker: 'tarkhunta',
            text: 'The structure is still swarming with carpenters! Wait for scaffolding removal.',
            isAlert: true
          });
          return;
        }
        if (isSpawnBlocked) {
          EventBus.get().emit('advisor:message', {
            speaker: 'tarkhunta',
            text: `${selectedBuilding.def.name} is completely surrounded! Clear space around the structure before training more units.`,
            isAlert: true
          });
          return;
        }
        if (this.onTrainUnit) this.onTrainUnit(uId);
      };
      this.buildItemsContainerEl.appendChild(trainBtn);
    }

    // Live Training Queue & Progress Display (full-width spanning both columns)
    if (selectedBuilding.trainingQueue && selectedBuilding.trainingQueue.length > 0) {
      const queueBox = document.createElement('div');
      const current = selectedBuilding.trainingQueue[0];
      const curDef = UNITS[current.unitDefId];
      const curShortName = curDef ? curDef.name.split(' ')[0] : current.unitDefId;
      const progressPct = Math.max(0, Math.min(100, Math.floor((1 - current.remainingTime / current.totalTime) * 100)));
      const isHaltedAt100 = selectedBuilding.isSpawnBlocked && current.remainingTime <= 0;

      queueBox.style.cssText = `grid-column: 1 / -1; margin-top: 6px; padding: 4px 6px; background: #1c140e; border: 1px solid ${isHaltedAt100 ? '#ef4444' : '#78350f'}; border-radius: 2px; width: 100%; box-sizing: border-box;`;
      queueBox.innerHTML = `
        <div style="display: flex; justify-content: space-between; font-size: 10px; color: ${isHaltedAt100 ? '#fca5a5' : '#fbbf24'}; font-weight: bold;">
          <span>${isHaltedAt100 ? 'Blocked: ' : 'Training: '}${curShortName}</span>
          <span>${isHaltedAt100 ? '100% (NO SPACE)' : `${Math.ceil(current.remainingTime)}s (${progressPct}%)`}</span>
        </div>
        <div style="width: 100%; height: 5px; background: #332211; margin-top: 3px; border: 1px solid ${isHaltedAt100 ? '#991b1b' : '#553311'}; border-radius: 1px; overflow: hidden;">
          <div style="width: ${isHaltedAt100 ? 100 : progressPct}%; height: 100%; background: ${isHaltedAt100 ? '#ef4444' : '#38bdf8'};"></div>
        </div>
        ${selectedBuilding.trainingQueue.length > 1 ? `
          <div style="font-size: 9px; color: #94a3b8; margin-top: 3px;">
            Queued (+${selectedBuilding.trainingQueue.length - 1}): ${selectedBuilding.trainingQueue.slice(1).map(q => UNITS[q.unitDefId]?.name.split(' ')[0] || q.unitDefId).join(', ')}
          </div>
        ` : ''}
      `;
      this.buildItemsContainerEl.appendChild(queueBox);
    }
  }

  public renderMinimap(
    camera: Camera2D,
    units: UnitEntity[],
    buildings: BuildingEntity[],
    mapW: number,
    mapH: number,
    alertPing?: { x: number; y: number } | null
  ): void {
    const ctx = this.minimapCtx;
    const cw = this.minimapCanvas.width;
    const ch = this.minimapCanvas.height;

    // Minimap background
    ctx.fillStyle = '#1c1712';
    ctx.fillRect(0, 0, cw, ch);

    const scaleX = cw / (mapW * TILE_SIZE);
    const scaleY = ch / (mapH * TILE_SIZE);

    // Buildings
    for (const b of buildings) {
      if (b.defId === 'lion_den') {
        ctx.fillStyle = '#854d0e';
      } else {
        ctx.fillStyle = b.owner === 'player' ? '#2de0a5' : '#e63946';
      }
      ctx.fillRect(b.tx * TILE_SIZE * scaleX, b.ty * TILE_SIZE * scaleY, b.def.width * TILE_SIZE * scaleX, b.def.height * TILE_SIZE * scaleY);
    }

    // Units
    for (const u of units) {
      if (u.defId === 'levantine_lion') {
        ctx.fillStyle = '#f59e0b'; // Amber lion blip
        ctx.fillRect(u.x * scaleX - 2.5, u.y * scaleY - 2.5, 5, 5);
      } else {
        ctx.fillStyle = u.owner === 'player' ? '#ffd166' : '#ff4d6d';
        ctx.fillRect(u.x * scaleX - 1.5, u.y * scaleY - 1.5, 3, 3);
      }
    }

    // Alert ping for Lion Sortie
    if (alertPing) {
      const pingPx = alertPing.x * scaleX;
      const pingPy = alertPing.y * scaleY;
      const pulseRadius = 4 + ((Date.now() % 1200) / 1200) * 14;
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(pingPx, pingPy, pulseRadius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.arc(pingPx, pingPy, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Camera viewport rectangle
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.strokeRect(
      camera.x * scaleX,
      camera.y * scaleY,
      (camera.viewportWidth / camera.zoom) * scaleX,
      (camera.viewportHeight / camera.zoom) * scaleY
    );
  }

  public updateWaveTimer(countdown: number | null): void {
    if (!this.trackerTimerEl) return;
    if (countdown !== null && countdown > 0) {
      this.trackerTimerEl.textContent = `Wave in: ${countdown}s`;
      this.trackerTimerEl.style.color = countdown <= 15 ? '#ef4444' : '#ffd166';
    } else {
      this.trackerTimerEl.textContent = 'All Waves Beaten';
      this.trackerTimerEl.style.color = '#2de0a5';
    }
  }

  public updateWaveStatus(countdown: number | null, isFinalCombat: boolean, isAllBeaten: boolean): void {
    if (!this.trackerTimerEl) return;
    if (countdown !== null && countdown > 0) {
      this.trackerTimerEl.textContent = `Wave in: ${countdown}s`;
      this.trackerTimerEl.style.color = countdown <= 15 ? '#ef4444' : '#ffd166';
    } else if (isFinalCombat) {
      this.trackerTimerEl.textContent = 'Final Assault in Combat!';
      this.trackerTimerEl.style.color = '#f97316';
    } else if (isAllBeaten) {
      this.trackerTimerEl.textContent = 'All Waves Beaten';
      this.trackerTimerEl.style.color = '#2de0a5';
    } else {
      this.trackerTimerEl.textContent = 'Assault in Combat!';
      this.trackerTimerEl.style.color = '#f59e0b';
    }
  }

  public updateObjectives(objectives: ObjectiveProgress[]): void {
    if (!this.objectivesListEl) return;
    this.objectivesListEl.innerHTML = '';

    for (const obj of objectives) {
      const item = document.createElement('div');
      item.style.display = 'flex';
      item.style.alignItems = 'flex-start';
      item.style.gap = '6px';
      item.style.lineHeight = '1.25';

      let icon = '<span style="color: #ffd166; font-weight: bold;">[ ]</span>';
      let textStyle = 'color: #e8dccb;';
      if (obj.isCompleted) {
        icon = '<span style="color: #2de0a5; font-weight: bold;">[✓]</span>';
        textStyle = 'color: #a0c49d; text-decoration: line-through;';
      } else if (obj.isFailed) {
        icon = '<span style="color: #ef4444; font-weight: bold;">[✕]</span>';
        textStyle = 'color: #ef4444;';
      }

      let progressStr = '';
      if (!obj.isCompleted && obj.targetAmount && obj.targetAmount > 1) {
        progressStr = ` <span style="color: #ffd166; font-size: 11px;">(${obj.currentAmount || 0}/${obj.targetAmount})</span>`;
      }

      item.innerHTML = `${icon} <span style="${textStyle}">${obj.description}${progressStr}</span>`;
      this.objectivesListEl.appendChild(item);
    }
  }
}
