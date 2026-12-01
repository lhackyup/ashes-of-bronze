import { BronzeAudioEngine } from './engine/audio/BronzeAudioEngine.ts';
import { Camera2D } from './engine/camera/Camera2D.ts';
import { TileRenderer } from './engine/rendering/TileRenderer.ts';
import { FogRenderer } from './engine/rendering/FogRenderer.ts';
import { GridGraph } from './engine/pathfinding/GridGraph.ts';
import { AStar } from './engine/pathfinding/AStar.ts';
import { EconomySystem } from './systems/EconomySystem.ts';
import { CombatSystem } from './systems/CombatSystem.ts';
import { TacticalDirector } from './ai/TacticalDirector.ts';
import { WildlifeDirector } from './ai/WildlifeDirector.ts';
import { UnitFSM } from './ai/UnitFSM.ts';
import { ScenarioLoader } from './campaign/ScenarioLoader.ts';
import { HUDController } from './ui/HUDController.ts';
import { UnitEntity } from './entities/UnitEntity.ts';
import { BuildingEntity } from './entities/BuildingEntity.ts';
import { TILE_SIZE } from './data/terrain.ts';
import { GridCoord } from './data/types.ts';
import { BUILDINGS } from './data/buildings.ts';
import { UNITS } from './data/units.ts';
import { EventBus } from './core/EventBus.ts';
import { SVGAProceduralBank } from './engine/rendering/SVGAProceduralBank.ts';
import { AssetLoader } from './engine/rendering/AssetLoader.ts';
import { ObjectiveManager } from './campaign/ObjectiveManager.ts';
import { CouncilModal } from './ui/CouncilModal.ts';
import { DebriefingModal } from './ui/DebriefingModal.ts';
import { TitleScreen } from './ui/TitleScreen.ts';
import { CampaignMapModal } from './ui/CampaignMapModal.ts';
import { ChronicleModal } from './ui/ChronicleModal.ts';
import { SettingsModal } from './ui/SettingsModal.ts';
import { NarrativeInterludeModal } from './ui/NarrativeInterludeModal.ts';
import { PrologueModal } from './ui/PrologueModal.ts';
import { EpilogueModal } from './ui/EpilogueModal.ts';
import {
  BATTLE_SNAPSHOT_SCHEMA_VERSION,
  BattleSnapshot,
  SaveManager,
  SerializedBuilding,
  SerializedUnit
} from './services/SaveManager.ts';

class GameApp {
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;

  private camera!: Camera2D;
  private tileRenderer!: TileRenderer;
  private fogRenderer!: FogRenderer;
  private gridGraph!: GridGraph;
  private audio!: BronzeAudioEngine;
  private economy!: EconomySystem;
  private combat!: CombatSystem;
  private tacticalDirector!: TacticalDirector;
  private wildlifeDirector: WildlifeDirector | null = null;
  private unsubscribeLionSlain: (() => void) | null = null;
  private hud!: HUDController;
  private currentScenario: any = null;

  private titleScreen!: TitleScreen;
  private campaignMapModal!: CampaignMapModal;
  private chronicleModal!: ChronicleModal;
  private settingsModal!: SettingsModal;
  private narrativeInterludeModal!: NarrativeInterludeModal;
  private objectiveManager!: ObjectiveManager;
  private councilModal!: CouncilModal;
  private debriefingModal!: DebriefingModal;
  private prologueModal!: PrologueModal;
  private epilogueModal!: EpilogueModal;

  private hasGameStarted: boolean = false;
  private isGamePaused: boolean = true;
  private gameSpeedMultiplier: number = 1.0;
  private hasHarvestedFirstTin: boolean = false;
  private hasWarnedWatchtower: boolean = false;
  private strongholdAttackAlertTimer: number = 0;
  private strongholdCriticalAlertGiven: boolean = false;

  private units: UnitEntity[] = [];
  private buildings: BuildingEntity[] = [];
  private decorations: Array<{ x: number; y: number; type: string; current: number; max: number }> = [];
  private floatingTexts: Array<{
    id: number;
    text: string;
    color: string;
    x: number;
    y: number;
    life: number;
    maxLife: number;
  }> = [];

  private combatParticles: Array<{
    x: number;
    y: number;
    vx: number;
    vy: number;
    color: string;
    life: number;
    maxLife: number;
    size: number;
  }> = [];

  private fallenWarriors: Array<{
    x: number;
    y: number;
    owner: string;
    defId: string;
    angle: number;
    life: number;
    maxLife: number;
  }> = [];

  private selectedUnits: UnitEntity[] = [];
  private selectedBuilding: BuildingEntity | null = null;
  private selectedVein: { name: string; type: string; current: number; max: number; tx: number; ty: number } | null = null;
  private buildingToPlace: string | null = null;
  private activeUnitCommand: 'move' | 'stop' | 'attack' | 'harvest' = 'move';
  private isCommandManuallyArmed = false;

  private isDraggingBox = false;
  private dragStart = { x: 0, y: 0 };
  private dragCurrent = { x: 0, y: 0 };

  private keysDown: Set<string> = new Set();
  private lastTime = 0;
  private nextEntityId = 1;

  public async init(): Promise<void> {
    this.canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;

    this.resizeCanvas();
    window.addEventListener('resize', () => this.resizeCanvas());

    // Initialize procedural generators and real 2D pixel art asset loader
    SVGAProceduralBank.init();
    await AssetLoader.init();

    // Load Current Scenario (persisted via SaveManager)
    const currentScenarioId = SaveManager.get().getCurrentScenarioId() || 'scenario_01_horned_sails';
    const scenario = await ScenarioLoader.loadScenario(currentScenarioId);
    this.currentScenario = scenario;

    const mapW = scenario.map.width;
    const mapH = scenario.map.height;

    this.gridGraph = new GridGraph(mapW, mapH);
    this.tileRenderer = new TileRenderer(mapW, mapH, 'plain');
    this.fogRenderer = new FogRenderer(mapW, mapH);
    this.audio = new BronzeAudioEngine();
    this.economy = new EconomySystem(scenario.player.initialResources);
    this.combat = new CombatSystem();
    this.tacticalDirector = new TacticalDirector(scenario, mapW, mapH);

    this.camera = new Camera2D(
      this.canvas.width,
      this.canvas.height,
      mapW * TILE_SIZE,
      mapH * TILE_SIZE
    );

    // Setup map terrain depending on scenario biome
    this.setupScenarioTerrain(scenario, mapW, mapH);

    // Position starting buildings and units
    const pStart = scenario.player.startPosition;
    if (scenario.id === 'scenario_10_the_iron_dawn') {
      // Scenario 10: The Iron Dawn - Stronghold of the New Age (64x64)
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);         // Acropolis Citadel
      this.gridGraph.setFoundation(pStart.tx + 6, pStart.ty - 6, 3, 3, true); // Terrace ready for Iron Bastion
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty, 2, 2, true);     // Granary
      this.gridGraph.setFoundation(pStart.tx, pStart.ty - 6, 3, 3, true);     // Barracks
      this.gridGraph.setFoundation(pStart.tx + 6, pStart.ty + 4, 2, 2, true); // South Watchtower
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty - 4, 2, 2, true); // West Watchtower

      // Core Citadel Stronghold
      const citadel = this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      if (citadel) {
        citadel.customName = 'Iron Citadel of the New Age';
        citadel.customDescription = 'The sovereign stronghold of the Levantine renaissance, where the iron secrets of the collapse are forged into the vanguard of a new civilization.';
      }

      this.spawnBuilding('granary', 'player', pStart.tx - 5, pStart.ty, true);
      this.spawnBuilding('barracks', 'player', pStart.tx, pStart.ty - 6, true);

      // Guard Watchtowers
      this.spawnBuilding('watchtower', 'player', pStart.tx + 6, pStart.ty + 4, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx - 5, pStart.ty - 4, true);

      // Cyclopean Rampart Walls creating chokepoint barriers at defiles
      const wallCoords = [
        { tx: pStart.tx + 5, ty: pStart.ty - 8 },
        { tx: pStart.tx + 6, ty: pStart.ty - 8 },
        { tx: pStart.tx + 7, ty: pStart.ty - 8 },
        { tx: pStart.tx + 8, ty: pStart.ty - 1 },
        { tx: pStart.tx + 8, ty: pStart.ty },
        { tx: pStart.tx - 6, ty: pStart.ty - 1 },
        { tx: pStart.tx - 6, ty: pStart.ty }
      ];
      for (const w of wallCoords) {
        this.spawnBuilding('cyclopean_wall', 'player', w.tx, w.ty, true);
      }

      // Starting Defenders (Player constructs the Iron Bastion and trains Iron Champions during the battle!)
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 1) * TILE_SIZE + 24, (pStart.ty - 7) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty - 7) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty - 7) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty - 3) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx + 5) * TILE_SIZE + 24, (pStart.ty - 4) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 4) * TILE_SIZE + 24, (pStart.ty - 3) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty - 5) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx + 4) * TILE_SIZE + 24, (pStart.ty - 5) * TILE_SIZE + 24);
      this.spawnUnit('bronze_swordsman', 'player', (pStart.tx + 1) * TILE_SIZE + 24, (pStart.ty - 2) * TILE_SIZE + 24);
      this.spawnUnit('bronze_swordsman', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty + 2) * TILE_SIZE + 24);

      // Rich Iron Deposits inside Citadel bluffs (tx: 14..16, ty: 48..49) and northern bluffs (tx: 28..30, ty: 35..36)
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          this.tileRenderer.setTile(14 + dx, 48 + dy, 'vein_iron', 950);
          this.gridGraph.setTileCost(14 + dx, 48 + dy, 0);
          this.tileRenderer.setTile(28 + dx, 35 + dy, 'vein_iron', 950);
          this.gridGraph.setTileCost(28 + dx, 35 + dy, 0);
        }
      }

      // Limestone quarries for megalithic ramparts (tx: 18..20, ty: 52..53)
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          this.tileRenderer.setTile(18 + dx, 52 + dy, 'vein_stone', 900);
          this.gridGraph.setTileCost(18 + dx, 52 + dy, 0);
        }
      }

      // Copper veins for equipment alloy (tx: 24..26, ty: 48..49)
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          this.tileRenderer.setTile(24 + dx, 48 + dy, 'vein_copper', 800);
          this.gridGraph.setTileCost(24 + dx, 48 + dy, 0);
        }
      }

      // Two Hostile Supreme Sea Peoples Invasion Redoubts:
      // Camp 1: Northern Estuary Beachhead (tx: 42, ty: 12)
      const camp1Tx = 42;
      const camp1Ty = 12;
      this.gridGraph.setFoundation(camp1Tx, camp1Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp1Tx, camp1Ty, true);
      this.gridGraph.setFoundation(camp1Tx + 4, camp1Ty, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', camp1Tx + 4, camp1Ty, true);
      this.spawnUnit('skirmisher', 'sea_peoples', (camp1Tx + 1) * TILE_SIZE + 24, (camp1Ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (camp1Tx + 2) * TILE_SIZE + 24, (camp1Ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (camp1Tx - 1) * TILE_SIZE + 24, (camp1Ty + 2) * TILE_SIZE + 24);

      // Camp 2: Eastern Defile Bastion (tx: 52, ty: 36)
      const camp2Tx = 52;
      const camp2Ty = 36;
      this.gridGraph.setFoundation(camp2Tx, camp2Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp2Tx, camp2Ty, true);
      this.gridGraph.setFoundation(camp2Tx, camp2Ty + 4, 3, 3, true);
      this.spawnBuilding('barracks', 'sea_peoples', camp2Tx, camp2Ty + 4, true);
      this.gridGraph.setFoundation(camp2Tx + 4, camp2Ty, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', camp2Tx + 4, camp2Ty, true);
      this.spawnUnit('spear_militia', 'sea_peoples', (camp2Tx + 1) * TILE_SIZE + 24, (camp2Ty + 2) * TILE_SIZE + 24);
      this.spawnUnit('bronze_swordsman', 'sea_peoples', (camp2Tx + 2) * TILE_SIZE + 24, (camp2Ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (camp2Tx - 1) * TILE_SIZE + 24, (camp2Ty + 1) * TILE_SIZE + 24);
    } else if (scenario.id === 'scenario_09_the_peoples_phalanx') {
      // Scenario 9: The People's Phalanx - Orontes Agricultural Floodplains (64x64)
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);         // Acropolis Enclave
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty - 2, 3, 3, true); // Terrace ready for People's Armory
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty, 2, 2, true);     // Granary
      this.gridGraph.setFoundation(pStart.tx, pStart.ty - 5, 3, 3, true);     // Barracks
      this.gridGraph.setFoundation(pStart.tx + 6, pStart.ty + 4, 2, 2, true); // East River Watchtower
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty - 4, 2, 2, true); // West Bluff Watchtower

      // Core Enclave Buildings
      const enclave = this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      if (enclave) {
        enclave.customName = 'Orontes Agricultural Enclave';
        enclave.customDescription = 'Central fortified command post coordinating the granaries and the mobilization of the peasant phalanx.';
      }

      this.spawnBuilding('granary', 'player', pStart.tx - 5, pStart.ty, true);
      this.spawnBuilding('barracks', 'player', pStart.tx, pStart.ty - 5, true);

      // Guard Watchtowers monitoring river fords
      this.spawnBuilding('watchtower', 'player', pStart.tx + 6, pStart.ty + 4, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx - 5, pStart.ty - 4, true);

      // Cyclopean Rampart Walls creating chokepoint gates along the river approaches
      const wallCoords = [
        { tx: pStart.tx + 4, ty: pStart.ty - 6 },
        { tx: pStart.tx + 5, ty: pStart.ty - 6 },
        { tx: pStart.tx - 6, ty: pStart.ty - 1 },
        { tx: pStart.tx - 6, ty: pStart.ty }
      ];
      for (const w of wallCoords) {
        this.spawnBuilding('cyclopean_wall', 'player', w.tx, w.ty, true);
      }

      // Starting Defenders (Player constructs the People's Armory and trains Iron Phalangites during the mission!)
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 1) * TILE_SIZE + 24, (pStart.ty - 6) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty - 6) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty - 3) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty - 5) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx + 4) * TILE_SIZE + 24, (pStart.ty - 4) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty - 1) * TILE_SIZE + 24);

      // Rich Iron Deposits in northern river bluffs (tx: 12..14, ty: 36..37)
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          this.tileRenderer.setTile(12 + dx, 36 + dy, 'vein_iron', 900);
          this.gridGraph.setTileCost(12 + dx, 36 + dy, 0);
        }
      }

      // Two Hostile Forward Encampments across the Orontes River:
      // Camp 1: Northern Riverbank Siege Camp (tx: 42, ty: 12)
      const camp1Tx = 42;
      const camp1Ty = 12;
      this.gridGraph.setFoundation(camp1Tx, camp1Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp1Tx, camp1Ty, true);
      this.gridGraph.setFoundation(camp1Tx + 4, camp1Ty, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', camp1Tx + 4, camp1Ty, true);
      this.spawnUnit('skirmisher', 'sea_peoples', (camp1Tx + 1) * TILE_SIZE + 24, (camp1Ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (camp1Tx + 2) * TILE_SIZE + 24, (camp1Ty + 3) * TILE_SIZE + 24);

      // Camp 2: Eastern Highland Siege Camp (tx: 52, ty: 32)
      const camp2Tx = 52;
      const camp2Ty = 32;
      this.gridGraph.setFoundation(camp2Tx, camp2Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp2Tx, camp2Ty, true);
      this.gridGraph.setFoundation(camp2Tx, camp2Ty + 4, 3, 3, true);
      this.spawnBuilding('barracks', 'sea_peoples', camp2Tx, camp2Ty + 4, true);
      this.spawnUnit('spear_militia', 'sea_peoples', (camp2Tx + 1) * TILE_SIZE + 24, (camp2Ty + 2) * TILE_SIZE + 24);
      this.spawnUnit('bronze_swordsman', 'sea_peoples', (camp2Tx + 2) * TILE_SIZE + 24, (camp2Ty + 3) * TILE_SIZE + 24);
    } else if (scenario.id === 'scenario_08_secret_black_blade') {
      // Scenario 8: The Secret of the Black Blade - Cilician Taurus Bloomery Sanctuary (64x64)
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty - 2, 3, 3, true); // Bloomery
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty, 2, 2, true);     // Granary
      this.gridGraph.setFoundation(pStart.tx, pStart.ty - 6, 3, 3, true);     // Barracks
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty + 4, 3, 3, true); // Chariot Stables terrace
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty + 4, 2, 2, true); // East Watchtower
      this.gridGraph.setFoundation(pStart.tx - 4, pStart.ty - 6, 2, 2, true); // West Watchtower

      // Core Sanctuary Buildings
      const redoubt = this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      if (redoubt) {
        redoubt.customName = 'Secret Forge Redoubt';
        redoubt.customDescription = 'Fortified stone compound sheltering the renegade metallurgical sanctuary and the secrets of forced-draft smelting.';
      }

      this.spawnBuilding('granary', 'player', pStart.tx - 5, pStart.ty, true);
      this.spawnBuilding('barracks', 'player', pStart.tx, pStart.ty - 6, true);

      // Guard Watchtowers
      this.spawnBuilding('watchtower', 'player', pStart.tx + 5, pStart.ty + 4, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx - 4, pStart.ty - 6, true);

      // Cyclopean Rampart Walls creating chokepoint barriers
      const wallCoords = [
        { tx: pStart.tx + 3, ty: pStart.ty - 7 },
        { tx: pStart.tx + 4, ty: pStart.ty - 7 },
        { tx: pStart.tx - 5, ty: pStart.ty - 4 },
        { tx: pStart.tx - 5, ty: pStart.ty - 3 }
      ];
      for (const w of wallCoords) {
        this.spawnBuilding('cyclopean_wall', 'player', w.tx, w.ty, true);
      }

      // Starting Defenders (Player constructs the Bloomery and trains Black Blade Warriors during the mission!)
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 1) * TILE_SIZE + 24, (pStart.ty - 7) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty - 7) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty - 6) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx + 4) * TILE_SIZE + 24, (pStart.ty - 5) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty - 1) * TILE_SIZE + 24);
      this.spawnUnit('bronze_swordsman', 'player', (pStart.tx + 4) * TILE_SIZE + 24, (pStart.ty + 1) * TILE_SIZE + 24);

      // Rich Hematite Iron Veins right adjacent to the bloomery furnace yard!
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          this.tileRenderer.setTile(22 + dx, 48 + dy, 'vein_iron', 850);
          this.gridGraph.setTileCost(22 + dx, 48 + dy, 0);
          this.tileRenderer.setTile(8 + dx, 43 + dy, 'vein_iron', 750);
          this.gridGraph.setTileCost(8 + dx, 43 + dy, 0);
          this.tileRenderer.setTile(17 + dx, 40 + dy, 'vein_iron', 650);
          this.gridGraph.setTileCost(17 + dx, 40 + dy, 0);
        }
      }

      // Two Hostile Mountain Raider/Brigand Outposts:
      // Outpost 1: Northern Gorge Lookout (tx: 30, ty: 22)
      const camp1Tx = 30;
      const camp1Ty = 22;
      this.gridGraph.setFoundation(camp1Tx, camp1Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp1Tx, camp1Ty, true);
      this.gridGraph.setFoundation(camp1Tx + 4, camp1Ty, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', camp1Tx + 4, camp1Ty, true);
      this.spawnUnit('skirmisher', 'sea_peoples', (camp1Tx + 1) * TILE_SIZE + 24, (camp1Ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (camp1Tx + 2) * TILE_SIZE + 24, (camp1Ty + 4) * TILE_SIZE + 24);

      // Outpost 2: Eastern Defile Warband (tx: 48, ty: 30)
      const camp2Tx = 48;
      const camp2Ty = 30;
      this.gridGraph.setFoundation(camp2Tx, camp2Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp2Tx, camp2Ty, true);
      this.gridGraph.setFoundation(camp2Tx - 4, camp2Ty, 3, 3, true);
      this.spawnBuilding('barracks', 'sea_peoples', camp2Tx - 4, camp2Ty, true);
      this.spawnUnit('spear_militia', 'sea_peoples', (camp2Tx - 1) * TILE_SIZE + 24, (camp2Ty + 2) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (camp2Tx + 1) * TILE_SIZE + 24, (camp2Ty + 3) * TILE_SIZE + 24);
    } else if (scenario.id === 'scenario_07_into_stone_gorges') {
      // Scenario 7: Into the Stone Gorges - Taurus Mountains Expedition (64x64)
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty - 2, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx, pStart.ty - 6, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty + 4, 3, 3, true); // Chariot Stables terrace
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty + 4, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx - 4, pStart.ty - 6, 2, 2, true);

      // Core Expedition Outpost
      const redoubt = this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      if (redoubt) {
        redoubt.customName = 'Taurus Expedition Redoubt';
        redoubt.customDescription = 'Forward fortified base of Tarkhunta at the southern gate of the Taurus gorges.';
      }
      this.spawnBuilding('bronze_foundry', 'player', pStart.tx + 5, pStart.ty - 2, true);
      this.spawnBuilding('granary', 'player', pStart.tx - 5, pStart.ty, true);
      this.spawnBuilding('barracks', 'player', pStart.tx, pStart.ty - 6, true);

      // Watchtowers guarding the gorge mouth
      this.spawnBuilding('watchtower', 'player', pStart.tx + 5, pStart.ty + 4, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx - 4, pStart.ty - 6, true);

      // Cyclopean Rampart Walls creating a defensive chokepoint gate
      const wallCoords = [
        { tx: pStart.tx + 3, ty: pStart.ty - 7 },
        { tx: pStart.tx + 4, ty: pStart.ty - 7 },
        { tx: pStart.tx - 5, ty: pStart.ty - 4 },
        { tx: pStart.tx - 5, ty: pStart.ty - 3 }
      ];
      for (const w of wallCoords) {
        this.spawnBuilding('cyclopean_wall', 'player', w.tx, w.ty, true);
      }

      // Starting Expedition Defenders (Player trains Highland Skirmishers at the Barracks!)
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 1) * TILE_SIZE + 24, (pStart.ty - 7) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty - 7) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty - 6) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 4) * TILE_SIZE + 24, (pStart.ty - 5) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty - 1) * TILE_SIZE + 24);
      this.spawnUnit('bronze_swordsman', 'player', (pStart.tx + 1) * TILE_SIZE + 24, (pStart.ty + 2) * TILE_SIZE + 24);

      // Two Hostile Lukka Ambush Outposts on high ridges:
      // Outpost 1: Eastern Gorge Defile (tx: 36, ty: 38)
      const camp1Tx = 36;
      const camp1Ty = 38;
      this.gridGraph.setFoundation(camp1Tx, camp1Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp1Tx, camp1Ty, true);
      this.gridGraph.setFoundation(camp1Tx + 4, camp1Ty, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', camp1Tx + 4, camp1Ty, true);
      this.spawnUnit('skirmisher', 'sea_peoples', (camp1Tx + 1) * TILE_SIZE + 24, (camp1Ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (camp1Tx + 2) * TILE_SIZE + 24, (camp1Ty + 4) * TILE_SIZE + 24);

      // Outpost 2: Northern Iron Sanctuary Gateway (tx: 48, ty: 18)
      const camp2Tx = 48;
      const camp2Ty = 18;
      this.gridGraph.setFoundation(camp2Tx, camp2Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp2Tx, camp2Ty, true);
      this.gridGraph.setFoundation(camp2Tx - 4, camp2Ty, 3, 3, true);
      this.spawnBuilding('barracks', 'sea_peoples', camp2Tx - 4, camp2Ty, true);
      this.spawnUnit('spear_militia', 'sea_peoples', (camp2Tx - 1) * TILE_SIZE + 24, (camp2Ty + 2) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (camp2Tx + 1) * TILE_SIZE + 24, (camp2Ty + 3) * TILE_SIZE + 24);
    } else if (scenario.id === 'scenario_06_war_of_rags') {
      // Scenario 6: The War of Rags and Bronze - Orontes Valley Borderlands (64x64)
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);
      this.gridGraph.setFoundation(pStart.tx + 6, pStart.ty - 2, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx, pStart.ty + 6, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty + 5, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 6, pStart.ty - 4, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx + 7, pStart.ty - 6, 2, 2, true);

      // Core Citadel Buildings
      const megaron = this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      if (megaron) {
        megaron.customName = 'Orontes Border Acropolis';
        megaron.customDescription = 'Southern citadel of Kar-Sur guarding the agricultural floodplains and the last bronze stores.';
      }
      this.spawnBuilding('bronze_foundry', 'player', pStart.tx + 6, pStart.ty - 2, true);
      this.spawnBuilding('granary', 'player', pStart.tx - 5, pStart.ty, true);
      this.spawnBuilding('barracks', 'player', pStart.tx, pStart.ty + 6, true);

      // Two Watchtowers guarding southern avenue and river approaches
      this.spawnBuilding('watchtower', 'player', pStart.tx - 6, pStart.ty - 4, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx + 7, pStart.ty - 6, true);

      // Cyclopean Rampart Walls creating defensive riverbank barriers
      const wallCoords = [
        { tx: pStart.tx - 6, ty: pStart.ty - 1 },
        { tx: pStart.tx - 6, ty: pStart.ty },
        { tx: pStart.tx - 6, ty: pStart.ty + 1 },
        { tx: pStart.tx + 2, ty: pStart.ty - 6 },
        { tx: pStart.tx + 3, ty: pStart.ty - 6 },
        { tx: pStart.tx + 4, ty: pStart.ty - 6 }
      ];
      for (const w of wallCoords) {
        this.spawnBuilding('cyclopean_wall', 'player', w.tx, w.ty, true);
      }

      // Starting Defenders
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty - 3) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 4) * TILE_SIZE + 24, (pStart.ty - 5) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 4) * TILE_SIZE + 24, (pStart.ty - 2) * TILE_SIZE + 24);
      this.spawnUnit('bronze_swordsman', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 6) * TILE_SIZE + 24, (pStart.ty + 8) * TILE_SIZE + 24);

      // Two Hostile Rival Coalition Forward Camps across the river:
      // Camp 1: Northern Riverbank Siege Camp (tx: 42, ty: 12)
      const camp1Tx = 42;
      const camp1Ty = 12;
      this.gridGraph.setFoundation(camp1Tx, camp1Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp1Tx, camp1Ty, true);
      this.gridGraph.setFoundation(camp1Tx + 4, camp1Ty, 3, 3, true);
      this.spawnBuilding('barracks', 'sea_peoples', camp1Tx + 4, camp1Ty, true);
      this.spawnUnit('spear_militia', 'sea_peoples', (camp1Tx + 1) * TILE_SIZE + 24, (camp1Ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'sea_peoples', (camp1Tx + 3) * TILE_SIZE + 24, (camp1Ty + 4) * TILE_SIZE + 24);

      // Camp 2: Eastern Highland Siege Camp (tx: 52, ty: 32)
      const camp2Tx = 52;
      const camp2Ty = 32;
      this.gridGraph.setFoundation(camp2Tx, camp2Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp2Tx, camp2Ty, true);
      this.gridGraph.setFoundation(camp2Tx, camp2Ty + 4, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', camp2Tx, camp2Ty + 4, true);
      this.spawnUnit('sea_raider', 'sea_peoples', (camp2Tx + 1) * TILE_SIZE + 24, (camp2Ty + 2) * TILE_SIZE + 24);
      this.spawnUnit('shardana_torchbearer', 'sea_peoples', (camp2Tx - 1) * TILE_SIZE + 24, (camp2Ty + 1) * TILE_SIZE + 24);
    } else if (scenario.id === 'scenario_05_silence_great_kings') {
      // Scenario 5: The Smoking Ruins of Ugarit & The Royal Cuneiform Archives (1177 BC)
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);
      this.gridGraph.setFoundation(pStart.tx + 6, pStart.ty - 2, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx, pStart.ty + 6, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty + 5, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 7, pStart.ty - 2, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx + 1, pStart.ty - 7, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx - 3, pStart.ty + 9, 2, 2, true);

      // Cyclopean slabs for library foundations
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty, true);
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty + 2, true);
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx + 4, pStart.ty, true);

      // Core Citadel Buildings: Acropolis (The Cuneiform Archives of Ugarit)
      const library = this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      if (library) {
        library.customName = 'Royal Cuneiform Library & Acropolis';
        library.customDescription = 'The Great Archives of Ugarit. Holds thousands of fired clay tablets inscribed with the laws, treaties, and history of the Bronze Age. Must be protected at all costs!';
      }
      this.spawnBuilding('bronze_foundry', 'player', pStart.tx + 6, pStart.ty - 2, true);
      this.spawnBuilding('granary', 'player', pStart.tx - 5, pStart.ty, true);
      this.spawnBuilding('barracks', 'player', pStart.tx, pStart.ty + 6, true);
      this.spawnBuilding('chariot_stable', 'player', pStart.tx + 5, pStart.ty + 5, true);

      // Three Strategic Bastion Watchtowers guarding main ruined avenues
      this.spawnBuilding('watchtower', 'player', pStart.tx - 7, pStart.ty - 2, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx + 1, pStart.ty - 7, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx - 3, pStart.ty + 9, true);

      // Defensive Cyclopean Rampart Walls creating barriers and protecting the library archives
      const wallCoords = [
        // Western coastal ramparts
        { tx: pStart.tx - 7, ty: pStart.ty + 1 },
        { tx: pStart.tx - 7, ty: pStart.ty + 2 },
        { tx: pStart.tx - 7, ty: pStart.ty + 3 },
        { tx: pStart.tx - 7, ty: pStart.ty - 3 },
        // Northern avenue gate
        { tx: pStart.tx + 3, ty: pStart.ty - 7 },
        { tx: pStart.tx - 1, ty: pStart.ty - 7 },
        // Southern perimeter
        { tx: pStart.tx - 1, ty: pStart.ty + 11 },
        { tx: pStart.tx - 2, ty: pStart.ty + 11 },
        { tx: pStart.tx + 2, ty: pStart.ty + 11 }
      ];
      for (const w of wallCoords) {
        this.spawnBuilding('cyclopean_wall', 'player', w.tx, w.ty, true);
      }

      // Starting Defenders
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 4) * TILE_SIZE + 24, (pStart.ty + 1) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty - 4) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 1) * TILE_SIZE + 24, (pStart.ty + 8) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 5) * TILE_SIZE + 24, (pStart.ty - 1) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty - 5) * TILE_SIZE + 24);
      this.spawnUnit('bronze_swordsman', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('war_chariot', 'player', (pStart.tx + 6) * TILE_SIZE + 24, (pStart.ty + 8) * TILE_SIZE + 24);

      // Two Hostile Sea Peoples Blockade Outposts in the ruins:
      // Outpost 1: Northwest Gorge Outpost
      const camp1Tx = 14;
      const camp1Ty = 6;
      this.gridGraph.setFoundation(camp1Tx, camp1Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp1Tx, camp1Ty, true);
      const b1Tx = 18;
      const b1Ty = 6;
      this.gridGraph.setFoundation(b1Tx, b1Ty, 3, 3, true);
      this.spawnBuilding('barracks', 'sea_peoples', b1Tx, b1Ty, true);
      const t1Tx = 16;
      const t1Ty = 10;
      this.gridGraph.setFoundation(t1Tx, t1Ty, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', t1Tx, t1Ty, true);

      this.spawnUnit('sea_raider', 'sea_peoples', (camp1Tx + 1) * TILE_SIZE + 24, (camp1Ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('shardana_torchbearer', 'sea_peoples', (b1Tx + 1) * TILE_SIZE + 24, (b1Ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'sea_peoples', (t1Tx + 1) * TILE_SIZE + 24, (t1Ty + 2) * TILE_SIZE + 24);

      // Outpost 2: Western Coast Beachhead Outpost
      const camp2Tx = 8;
      const camp2Ty = 40;
      this.gridGraph.setFoundation(camp2Tx, camp2Ty, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', camp2Tx, camp2Ty, true);
      const t2Tx = 12;
      const t2Ty = 38;
      this.gridGraph.setFoundation(t2Tx, t2Ty, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', t2Tx, t2Ty, true);

      this.spawnUnit('sea_raider', 'sea_peoples', (camp2Tx + 1) * TILE_SIZE + 24, (camp2Ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (t2Tx + 1) * TILE_SIZE + 24, (t2Ty + 2) * TILE_SIZE + 24);
      this.spawnUnit('shardana_torchbearer', 'sea_peoples', (camp2Tx - 1) * TILE_SIZE + 24, (camp2Ty + 1) * TILE_SIZE + 24);
    } else if (scenario.id === 'scenario_04_siege_kadesh_sea') {
      // Scenario 4: Fortress Citadel of Kadesh-on-Sea under Grand Nocturnal Siege
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);
      this.gridGraph.setFoundation(pStart.tx + 6, pStart.ty - 2, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx, pStart.ty + 6, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty + 5, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 8, pStart.ty - 2, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx + 2, pStart.ty - 7, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx + 2, pStart.ty + 10, 2, 2, true);

      // Cyclopean slabs
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty, true);
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty + 2, true);
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx + 4, pStart.ty, true);

      // Core Citadel Buildings
      this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      this.spawnBuilding('bronze_foundry', 'player', pStart.tx + 6, pStart.ty - 2, true);
      this.spawnBuilding('granary', 'player', pStart.tx - 5, pStart.ty, true);
      this.spawnBuilding('barracks', 'player', pStart.tx, pStart.ty + 6, true);
      this.spawnBuilding('chariot_stable', 'player', pStart.tx + 5, pStart.ty + 5, true);

      // Three Fortress Watchtowers guarding main avenues
      this.spawnBuilding('watchtower', 'player', pStart.tx - 8, pStart.ty - 2, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx + 2, pStart.ty - 7, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx + 2, pStart.ty + 10, true);

      // Cyclopean Rampart Walls creating chokepoints and bastion gates
      const wallCoords = [
        // Western Sea Gate Rampart
        { tx: pStart.tx - 8, ty: pStart.ty + 1 },
        { tx: pStart.tx - 8, ty: pStart.ty + 2 },
        { tx: pStart.tx - 8, ty: pStart.ty + 3 },
        { tx: pStart.tx - 8, ty: pStart.ty - 3 },
        { tx: pStart.tx - 8, ty: pStart.ty - 4 },
        // Northern Defile Barrier
        { tx: pStart.tx + 1, ty: pStart.ty - 8 },
        { tx: pStart.tx, ty: pStart.ty - 8 },
        { tx: pStart.tx + 4, ty: pStart.ty - 8 },
        { tx: pStart.tx + 5, ty: pStart.ty - 8 },
        // Southern Defile Barrier
        { tx: pStart.tx + 1, ty: pStart.ty + 12 },
        { tx: pStart.tx, ty: pStart.ty + 12 },
        { tx: pStart.tx + 4, ty: pStart.ty + 12 },
        { tx: pStart.tx + 5, ty: pStart.ty + 12 }
      ];
      for (const w of wallCoords) {
        this.spawnBuilding('cyclopean_wall', 'player', w.tx, w.ty, true);
      }

      // Starting Citadel Defenders:
      // 3 donkey logistics caravans
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty - 2) * TILE_SIZE + 24);

      // 2 Royal War Chariots stationed in the courtyard
      this.spawnUnit('war_chariot', 'player', (pStart.tx + 4) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('war_chariot', 'player', (pStart.tx + 6) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);

      // 3 Cypriot Composite Bowmen stationed behind ramparts
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 7) * TILE_SIZE + 24, (pStart.ty - 1) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty - 6) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 9) * TILE_SIZE + 24);

      // 3 Tower-Shield Spearmen holding the gates
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 7) * TILE_SIZE + 24, (pStart.ty) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 1) * TILE_SIZE + 24, (pStart.ty - 7) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 1) * TILE_SIZE + 24, (pStart.ty + 11) * TILE_SIZE + 24);

      // 2 Khopesh Bronze Warriors
      this.spawnUnit('bronze_swordsman', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty + 1) * TILE_SIZE + 24);
      this.spawnUnit('bronze_swordsman', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);

      // 1 Hostile Sea Peoples Fortified Outpost in the Northern Gorge
      // Sea Camp (Headquarters & war hearth)
      const campTx = 29;
      const campTy = 4;
      this.gridGraph.setFoundation(campTx, campTy, 3, 3, true);
      this.spawnBuilding('sea_camp', 'sea_peoples', campTx, campTy, true);

      // Sea Peoples Barracks (Forges & trains raiding squads)
      const barracksTx = 33;
      const barracksTy = 4;
      this.gridGraph.setFoundation(barracksTx, barracksTy, 3, 3, true);
      this.spawnBuilding('barracks', 'sea_peoples', barracksTx, barracksTy, true);

      // Sea Peoples Watchtower (Guards the southern entrance to the gorge)
      const towerTx = 26;
      const towerTy = 7;
      this.gridGraph.setFoundation(towerTx, towerTy, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', towerTx, towerTy, true);

      // Hostile Troops already stationed on the ground defending the outpost
      this.spawnUnit('sea_raider', 'sea_peoples', (campTx + 1) * TILE_SIZE + 24, (campTy + 3) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (barracksTx + 1) * TILE_SIZE + 24, (barracksTy + 3) * TILE_SIZE + 24);
      this.spawnUnit('shardana_torchbearer', 'sea_peoples', (campTx - 1) * TILE_SIZE + 24, (campTy + 1) * TILE_SIZE + 24);
      this.spawnUnit('shardana_torchbearer', 'sea_peoples', (barracksTx + 3) * TILE_SIZE + 24, (barracksTy + 1) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'sea_peoples', (towerTx + 2) * TILE_SIZE + 24, (towerTy + 1) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'sea_peoples', (towerTx) * TILE_SIZE + 24, (towerTy + 2) * TILE_SIZE + 24);
    } else if (scenario.id === 'scenario_03_gate_of_cedars') {
      // Scenario 3: Highland fortress safeguarding the Gate of Cedars
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx, pStart.ty - 4, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx, pStart.ty + 5, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 4, pStart.ty, 2, 2, true);

      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty, true);
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty + 2, true);
      this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      this.spawnBuilding('bronze_foundry', 'player', pStart.tx + 5, pStart.ty, true);
      this.spawnBuilding('granary', 'player', pStart.tx, pStart.ty - 4, true);
      this.spawnBuilding('barracks', 'player', pStart.tx, pStart.ty + 5, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx - 4, pStart.ty, true);

      // Starting units (2 donkey caravans, 2 spearmen, 2 slingers, 1 composite bowman)
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 6) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty - 2) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 4) * TILE_SIZE + 24, (pStart.ty + 2) * TILE_SIZE + 24);

      // Forward hostile ambush camp in the northeastern cedar woods: "L'Imboscata nei Boschi"
      const ambushTx = 44;
      const ambushTy = 10;
      this.gridGraph.setFoundation(ambushTx, ambushTy, 2, 2, true);
      this.spawnBuilding('watchtower', 'sea_peoples', ambushTx, ambushTy, true);
      this.spawnUnit('sea_raider', 'sea_peoples', (ambushTx - 1) * TILE_SIZE + 24, (ambushTy + 2) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (ambushTx + 2) * TILE_SIZE + 24, (ambushTy + 1) * TILE_SIZE + 24);
      this.spawnUnit('sea_raider', 'sea_peoples', (ambushTx + 1) * TILE_SIZE + 24, (ambushTy + 3) * TILE_SIZE + 24);
    } else if (scenario.id === 'scenario_02_last_cargo_alashiya') {
      // Scenario 2: Established beachhead outpost facing the reefs
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx, pStart.ty + 5, 3, 3, true);
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty - 2, 2, 2, true);
      this.gridGraph.setFoundation(pStart.tx - 5, pStart.ty + 5, 2, 2, true);

      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty, true);
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty + 2, true);
      this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      this.spawnBuilding('bronze_foundry', 'player', pStart.tx + 5, pStart.ty, true);
      this.spawnBuilding('barracks', 'player', pStart.tx, pStart.ty + 5, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx - 5, pStart.ty - 2, true);
      this.spawnBuilding('watchtower', 'player', pStart.tx - 5, pStart.ty + 5, true);

      // Starting units including the new Cypriot Composite Bowmen!
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 3) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 3) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 4) * TILE_SIZE + 24, (pStart.ty - 1) * TILE_SIZE + 24);
      this.spawnUnit('composite_bowman', 'player', (pStart.tx - 4) * TILE_SIZE + 24, (pStart.ty + 5) * TILE_SIZE + 24);
    } else {
      // Scenario 1: Initial coastal redoubt
      this.gridGraph.setFoundation(pStart.tx, pStart.ty, 4, 4, true);
      this.gridGraph.setFoundation(pStart.tx + 5, pStart.ty, 3, 3, true);
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty, true);
      this.spawnBuilding('cyclopean_slab', 'player', pStart.tx - 2, pStart.ty + 2, true);
      this.spawnBuilding('acropolis', 'player', pStart.tx, pStart.ty, true);
      this.spawnBuilding('bronze_foundry', 'player', pStart.tx + 5, pStart.ty, true);

      // Spawn starting units at exact tile centers
      this.spawnUnit('donkey_caravan', 'player', (pStart.tx + 2) * TILE_SIZE + 24, (pStart.ty + 5) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty + 3) * TILE_SIZE + 24);
      this.spawnUnit('spear_militia', 'player', (pStart.tx - 2) * TILE_SIZE + 24, (pStart.ty + 5) * TILE_SIZE + 24);
      this.spawnUnit('skirmisher', 'player', (pStart.tx - 4) * TILE_SIZE + 24, (pStart.ty + 4) * TILE_SIZE + 24);
    }

    // Clean up any previous lion trophy listener before initializing wildlife
    if (this.unsubscribeLionSlain) {
      this.unsubscribeLionSlain();
      this.unsubscribeLionSlain = null;
    }

    // Initialize Wildlife Director & Lion's Rocky Den (placed in rugged periphery)
    const lionDenPositions: Record<string, { tx: number; ty: number }> = {
      scenario_02_last_cargo_alashiya: { tx: 36, ty: 8 },
      scenario_03_gate_of_cedars: { tx: 32, ty: 38 },
      scenario_05_silence_great_kings: { tx: 43, ty: 13 },
      scenario_08_secret_black_blade: { tx: 28, ty: 36 }
    };

    const denPos = lionDenPositions[scenario.id];
    if (denPos) {
      this.wildlifeDirector = new WildlifeDirector(denPos.tx, denPos.ty);
      this.wildlifeDirector.initDen((defId, owner, tx, ty) => this.spawnBuilding(defId, owner, tx, ty, true));

      // Listen for lion slain trophy reward
      this.unsubscribeLionSlain = EventBus.get().on('wildlife:lion_slain', (data: { grainReward: number }) => {
        this.economy.resources.grain = (this.economy.resources.grain || 0) + data.grainReward;
        EventBus.get().emit('economy:changed', this.economy.resources);
        EventBus.get().emit('fx:floating_text', {
          text: `+${data.grainReward} GRAIN (LION TROPHY)!`,
          color: '#2de0a5',
          x: ((this.wildlifeDirector?.denTx ?? denPos.tx) + 1) * TILE_SIZE,
          y: ((this.wildlifeDirector?.denTy ?? denPos.ty) + 1) * TILE_SIZE - 20
        });
      });
    } else {
      this.wildlifeDirector = null;
    }

    this.camera.centerOn(pStart.tx * TILE_SIZE, pStart.ty * TILE_SIZE);
    this.resizeCanvas();
    this.updateFogOfWar();

    this.hud = new HUDController();
    this.hud.setUnlockedBuildings(scenario.player.unlockedBuildings || []);
    this.hud.setUnlockedUnits(scenario.player.unlockedUnits || []);
    this.hud.onSelectBuildItem = (defId: string) => {
      this.buildingToPlace = defId;
      this.refreshHUDSelection();
    };
    this.hud.onTrainUnit = (unitDefId: string) => {
      this.trainUnit(unitDefId);
      this.refreshHUDSelection();
    };
    this.hud.onSelectUnitCommand = (cmd: 'move' | 'stop' | 'attack' | 'harvest') => {
      if (cmd === 'stop') {
        for (const u of this.selectedUnits) {
          if (u.owner === 'player') {
            u.path = [];
            u.state = 'IDLE';
            u.targetEntityId = null;
            u.targetMineCoord = null;
            u.isHalted = true;
            u.isAttackMove = false;
          }
        }
        EventBus.get().emit('audio:command');
        if (this.selectedUnits.length > 0) {
          EventBus.get().emit('fx:floating_text', {
            text: 'HALT!',
            color: '#ffd166',
            x: this.selectedUnits[0].x,
            y: this.selectedUnits[0].y - 20
          });
        }
        this.activeUnitCommand = 'stop';
        this.isCommandManuallyArmed = false;
        this.refreshHUDSelection();
      } else {
        this.activeUnitCommand = cmd;
        this.isCommandManuallyArmed = true;
        EventBus.get().emit('audio:click');
        this.refreshHUDSelection();
      }
    };
    this.hud.onAssignHarvest = () => {
      if (this.selectedVein) {
        const workers = this.selectedUnits.filter(u => u.owner === 'player' && (u.def.category === 'worker' || !!u.def.cargoCapacity));
        if (workers.length > 0) {
          for (const w of workers) {
            w.targetMineCoord = { tx: this.selectedVein.tx, ty: this.selectedVein.ty };
            w.state = 'HARVESTING';
            w.path = [];
          }
          EventBus.get().emit('audio:command');
          EventBus.get().emit('fx:floating_text', {
            text: 'HARVESTING STARTED',
            color: '#38bdf8',
            x: workers[0].x,
            y: workers[0].y - 20
          });
        } else {
          const idleWorker = this.units.find(u => u.owner === 'player' && (u.def.category === 'worker' || !!u.def.cargoCapacity) && u.hp > 0);
          if (idleWorker) {
            idleWorker.targetMineCoord = { tx: this.selectedVein.tx, ty: this.selectedVein.ty };
            idleWorker.state = 'HARVESTING';
            idleWorker.path = [];
            EventBus.get().emit('audio:command');
            EventBus.get().emit('fx:floating_text', {
              text: 'CARAVAN ASSIGNED',
              color: '#38bdf8',
              x: idleWorker.x,
              y: idleWorker.y - 20
            });
          } else {
            EventBus.get().emit('advisor:message', {
              speaker: 'burna_khabir',
              text: 'No Donkey Caravans available! Train one at the Megaron.',
              isAlert: true
            });
          }
        }
      }
    };

    // Initialize Settings from SaveManager
    const initialSettings = SaveManager.get().getSettings();
    this.gameSpeedMultiplier = initialSettings.gameSpeed || 1.0;
    this.camera.panSpeed = initialSettings.panSpeed || 650;

    // Instantiate Campaign Transversal Modals & Menus
    this.titleScreen = new TitleScreen();
    this.campaignMapModal = new CampaignMapModal();
    this.chronicleModal = new ChronicleModal();
    this.settingsModal = new SettingsModal(this.audio);

    this.objectiveManager = new ObjectiveManager(scenario);
    this.councilModal = new CouncilModal(() => {
      this.closeAllModals();
      this.hasGameStarted = true;
      this.isGamePaused = false;
      this.updateFogOfWar();
      this.audio.startBGM();
    });
    this.councilModal.setScenario(scenario);

    this.narrativeInterludeModal = new NarrativeInterludeModal();
    this.narrativeInterludeModal.onProceedToNext = (nextScenarioId: string) => {
      const save = SaveManager.get();
      if (!save.isScenarioUnlocked(nextScenarioId)) {
        console.warn(`Cannot proceed to locked scenario: ${nextScenarioId}`);
        this.closeAllModals();
        this.campaignMapModal.show();
        return;
      }
      save.setCurrentScenarioId(nextScenarioId);
      window.location.reload();
    };
    this.narrativeInterludeModal.onOpenMap = () => {
      this.closeAllModals();
      this.campaignMapModal.show();
    };
    this.narrativeInterludeModal.onOpenChronicle = () => {
      this.closeAllModals();
      this.chronicleModal.show();
    };

    this.debriefingModal = new DebriefingModal(
      () => window.location.reload(),
      (fromScenarioId: string, nextScenarioId: string) => {
        const save = SaveManager.get();
        if (!save.isScenarioCompleted(fromScenarioId)) {
          console.warn(`Cannot advance: ${fromScenarioId} was not completed.`);
          return;
        }
        this.closeAllModals();
        if (nextScenarioId && save.isScenarioUnlocked(nextScenarioId)) {
          this.narrativeInterludeModal.show(fromScenarioId, nextScenarioId);
        } else {
          this.campaignMapModal.show();
        }
      },
      () => {
        this.loadBattleFromSlot();
      }
    );

    this.prologueModal = new PrologueModal();
    this.prologueModal.onBegin = () => {
      SaveManager.get().setHasSeenPrologue(true);
      this.closeAllModals();
      this.councilModal.show();
    };
    this.prologueModal.onOpenMap = () => {
      this.closeAllModals();
      this.campaignMapModal.show();
    };
    this.prologueModal.onClose = () => {
      this.closeAllModals();
      if (this.hasGameStarted) {
        this.isGamePaused = false;
        this.updateFogOfWar();
      } else {
        this.titleScreen.show();
      }
    };

    this.epilogueModal = new EpilogueModal();
    this.epilogueModal.onOpenChronicle = () => {
      this.closeAllModals();
      this.chronicleModal.show();
    };
    this.epilogueModal.onOpenMap = () => {
      this.closeAllModals();
      this.campaignMapModal.show();
    };
    this.epilogueModal.onReplay = () => {
      window.location.reload();
    };
    this.epilogueModal.onReturnToTitle = () => {
      this.closeAllModals();
      this.isGamePaused = true;
      this.titleScreen.show();
    };

    // Title Screen button actions
    this.titleScreen.onResumeSavedBattle = () => {
      this.loadBattleFromSlot();
    };
    this.titleScreen.onContinue = () => {
      this.closeAllModals();
      const save = SaveManager.get();
      if (save.getCurrentScenarioId() === 'scenario_01_horned_sails' && !save.hasSeenPrologue()) {
        this.prologueModal.show();
      } else {
        this.councilModal.show();
      }
    };
    this.titleScreen.onOpenPrologue = () => {
      this.closeAllModals();
      this.prologueModal.show();
    };
    this.titleScreen.onOpenEpilogue = () => {
      this.closeAllModals();
      this.epilogueModal.show();
    };
    this.titleScreen.onOpenMap = () => {
      this.closeAllModals();
      this.campaignMapModal.show();
    };
    this.titleScreen.onOpenChronicle = () => {
      this.closeAllModals();
      this.chronicleModal.show();
    };
    this.titleScreen.onOpenSettings = () => {
      this.closeAllModals();
      this.settingsModal.show(false);
    };
    this.titleScreen.onNewCampaign = () => {
      window.location.reload();
    };

    // Strategic Map actions
    this.campaignMapModal.onSelectScenario = (scenarioId: string) => {
      const save = SaveManager.get();
      if (!save.isScenarioUnlocked(scenarioId)) {
        console.warn(`Scenario ${scenarioId} is locked. Complete previous scenario first.`);
        return;
      }
      if (save.setCurrentScenarioId(scenarioId)) {
        window.location.reload();
      }
    };
    this.campaignMapModal.onShowInterlude = (fromScenarioId: string, toScenarioId: string) => {
      const save = SaveManager.get();
      if (!save.isScenarioUnlocked(toScenarioId)) {
        console.warn(`Interlude to ${toScenarioId} is locked. Complete previous scenario first.`);
        return;
      }
      this.closeAllModals();
      this.narrativeInterludeModal.show(fromScenarioId, toScenarioId);
    };
    this.campaignMapModal.onOpenPrologue = () => {
      this.closeAllModals();
      this.prologueModal.show();
    };
    this.campaignMapModal.onOpenEpilogue = () => {
      this.closeAllModals();
      this.epilogueModal.show();
    };
    this.campaignMapModal.onClose = () => {
      this.closeAllModals();
      if (this.hasGameStarted) {
        this.isGamePaused = false;
        this.updateFogOfWar();
      } else {
        this.titleScreen.show();
      }
    };

    // Chronicle Modal actions
    this.chronicleModal.onProceedToBattle = () => {
      this.closeAllModals();
      if (this.hasGameStarted) {
        this.isGamePaused = false;
        this.updateFogOfWar();
      } else {
        this.councilModal.show();
      }
    };
    this.chronicleModal.onClose = () => {
      this.closeAllModals();
      if (this.hasGameStarted) {
        this.isGamePaused = false;
        this.updateFogOfWar();
      } else {
        this.titleScreen.show();
      }
    };

    // Settings Modal actions
    this.settingsModal.onResume = () => {
      this.closeAllModals();
      if (this.hasGameStarted) {
        this.isGamePaused = false;
        this.updateFogOfWar();
      } else {
        this.titleScreen.show();
      }
    };
    this.settingsModal.onRestartScenario = () => {
      window.location.reload();
    };
    this.settingsModal.onSaveBattle = () => {
      return this.saveBattleToSlot();
    };
    this.settingsModal.onLoadBattle = () => {
      this.loadBattleFromSlot();
    };
    this.settingsModal.onExportSave = () => {
      this.exportSaveToFile();
    };
    this.settingsModal.onImportSave = (jsonText: string) => {
      this.importSaveFromFile(jsonText);
    };
    this.settingsModal.onOpenCouncil = () => {
      this.closeAllModals();
      this.councilModal.show();
    };
    this.settingsModal.onReturnToMap = () => {
      this.closeAllModals();
      this.campaignMapModal.show();
    };
    this.settingsModal.onReturnToTitle = () => {
      this.closeAllModals();
      this.isGamePaused = true;
      this.titleScreen.show();
    };
    this.settingsModal.onSpeedChanged = (speed: number) => {
      this.gameSpeedMultiplier = speed;
    };
    this.settingsModal.onPanSpeedChanged = (panSpeed: number) => {
      this.camera.panSpeed = panSpeed;
    };

    // Wire Top Bar Buttons
    document.getElementById('btn-open-council')?.addEventListener('click', () => {
      this.closeAllModals();
      this.isGamePaused = true;
      this.councilModal.show();
    });
    document.getElementById('btn-open-map')?.addEventListener('click', () => {
      this.closeAllModals();
      this.isGamePaused = true;
      this.campaignMapModal.show();
    });
    document.getElementById('btn-open-chronicle')?.addEventListener('click', () => {
      this.closeAllModals();
      this.isGamePaused = true;
      this.chronicleModal.show();
    });
    document.getElementById('btn-open-settings')?.addEventListener('click', () => {
      this.closeAllModals();
      this.isGamePaused = true;
      this.settingsModal.show(true);
    });

    // Wire Floating Text visual FX
    EventBus.get().on('fx:floating_text', (data: { text: string; color: string; x: number; y: number }) => {
      this.floatingTexts.push({
        id: this.nextEntityId++,
        text: data.text,
        color: data.color || '#fef08a',
        x: data.x,
        y: data.y,
        life: 1.3,
        maxLife: 1.3
      });
    });

    // Wire Combat hit spark particles
    EventBus.get().on('fx:combat_hit', (data: { x: number; y: number; color?: string }) => {
      for (let i = 0; i < 6; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 35 + Math.random() * 85;
        this.combatParticles.push({
          x: data.x,
          y: data.y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          color: data.color || '#fbbf24',
          life: 0.35 + Math.random() * 0.25,
          maxLife: 0.6,
          size: 1.5 + Math.random() * 2.0
        });
      }
    });

    // Wire fallen warriors (battlefield decals)
    EventBus.get().on('combat:unit_killed', (u: UnitEntity) => {
      this.fallenWarriors.push({
        x: u.x,
        y: u.y,
        owner: u.owner,
        defId: u.defId,
        angle: Math.random() * Math.PI * 2,
        life: 22,
        maxLife: 22
      });
    });

    // Wire building damaged warnings (particularly for central Acropolis / Megaron / Citadel)
    EventBus.get().on('combat:building_damaged', (data: { building: BuildingEntity; damage: number }) => {
      const b = data.building;
      if (b.owner === 'player' && b.defId === 'acropolis') {
        const buildingName = b.customName || 'The Megaron Acropolis';
        const now = performance.now();
        if (now - this.strongholdAttackAlertTimer > 6000) {
          this.strongholdAttackAlertTimer = now;
          EventBus.get().emit('audio:horn_alert');
          EventBus.get().emit('fx:floating_text', {
            text: `⚠ ${buildingName.toUpperCase()} UNDER ATTACK! ⚠`,
            color: '#ef4444',
            x: b.centerX,
            y: b.centerY - (b.def.height * TILE_SIZE) / 2 - 28
          });
          EventBus.get().emit('advisor:message', {
            speaker: 'tarkhunta',
            text: `Wanax! Hostile forces are assaulting ${buildingName}! Rally our defenders to the sanctuary at once!`,
            isAlert: true
          });
        }

        // Critical HP threshold alert (< 35% HP)
        if (b.hp > 0 && b.hp <= b.maxHp * 0.35 && !this.strongholdCriticalAlertGiven) {
          this.strongholdCriticalAlertGiven = true;
          EventBus.get().emit('audio:horn_alert');
          EventBus.get().emit('fx:floating_text', {
            text: `🔥 CRITICAL: ${buildingName.toUpperCase()} STRUCTURAL COLLAPSE IMMINENT! 🔥`,
            color: '#dc2626',
            x: b.centerX,
            y: b.centerY - (b.def.height * TILE_SIZE) / 2 - 40
          });
          EventBus.get().emit('advisor:message', {
            speaker: 'burna_khabir',
            text: `The foundations of ${buildingName} are crumbling under enemy fire! If the sanctuary falls, all is lost!`,
            isAlert: true
          });
        }
      }
    });

    // Wire Victory / Defeat events
    EventBus.get().on('scenario:victory', (data: any) => {
      this.isGamePaused = true;
      // Clear quick-save slot if it belonged to this newly completed scenario
      const existingBattle = SaveManager.get().getBattleSnapshot();
      if (existingBattle && existingBattle.scenarioId === scenario.id) {
        SaveManager.get().clearBattleSnapshot();
      }
      if (scenario.id === 'scenario_10_the_iron_dawn') {
        SaveManager.get().markScenarioCompleted(scenario.id, null, {
          scenarioId: scenario.id,
          title: scenario.title,
          act: 3,
          entry: "The Iron Dawn has arrived! The supreme armada of the Sea Peoples coalition has been crushed beneath the bolts of the Iron-Plated Bastion and the cleaving blades of the Iron Champions. The Grand Warlord has fallen, his horned banner sinking into the surf. Civilization has endured the catastrophe: from this day forward, humanity belongs to the Age of Iron!",
          bestTimeSeconds: data.stats.elapsedSeconds
        });
        this.closeAllModals();
        this.epilogueModal.show(data.stats, data.objectives);
      } else {
        this.debriefingModal.showVictory(data.stats, data.objectives, scenario.id);
      }
    });
    EventBus.get().on('scenario:defeat', (data: any) => {
      this.isGamePaused = true;
      this.debriefingModal.showDefeat(data.reason, data.stats, data.objectives, scenario.id);
    });

    this.setupInputHandlers();

    // Check if an autoloaded saved battle was requested (e.g. Resume Saved Battle or cross-scenario Load/Import)
    const shouldAutoloadBattle = SaveManager.get().consumeAutoloadBattleRequest();
    const pendingSnapshot = shouldAutoloadBattle ? SaveManager.get().getBattleSnapshot() : null;
    if (pendingSnapshot && pendingSnapshot.scenarioId === scenario.id) {
      this.restoreBattleSnapshot(pendingSnapshot);
    } else {
      // Show initial Title Screen on startup
      this.isGamePaused = true;
      this.titleScreen.show();

      // Send initial narrative advisor briefing
      EventBus.get().emit('advisor:message', {
        speaker: 'burna_khabir',
        text: scenario.narrative.dialogues[0].message,
        isAlert: false
      });
    }

    // Start game loop
    requestAnimationFrame((t) => this.gameLoop(t));
  }

  private setupScenarioTerrain(scenario: any, mapW: number, mapH: number): void {
    if (scenario.id === 'scenario_10_the_iron_dawn') {
      this.setupIronDawnMap(mapW, mapH);
    } else if (scenario.id === 'scenario_07_into_stone_gorges' || scenario.map.biome === 'taurus_mountains') {
      this.setupStoneGorgesMap(mapW, mapH);
    } else if (scenario.id === 'scenario_06_war_of_rags' || scenario.map.biome === 'orontes_borderlands') {
      this.setupOrontesBorderlandsMap(mapW, mapH);
    } else if (scenario.id === 'scenario_05_silence_great_kings' || scenario.map.biome === 'cyclopean_ruins') {
      this.setupUgaritRuinsMap(mapW, mapH);
    } else if (scenario.id === 'scenario_04_siege_kadesh_sea' || scenario.map.biome === 'kadesh_night_siege') {
      this.setupNightSiegeMap(mapW, mapH);
    } else if (scenario.id === 'scenario_03_gate_of_cedars' || scenario.map.biome === 'lebanon_cedar_pass') {
      this.setupCedarPassMap(mapW, mapH);
    } else if (scenario.id === 'scenario_02_last_cargo_alashiya' || scenario.map.biome === 'shallows_of_ugarit') {
      this.setupUgaritShallowsMap(mapW, mapH);
    } else {
      this.setupLevantineMap(mapW, mapH);
    }
  }

  private captureBattleSnapshot(): BattleSnapshot {
    const serializedBuildings: SerializedBuilding[] = this.buildings
      .filter(b => b.hp > 0 || b.def.indestructible || b.defId === 'lion_den')
      .map(b => ({
        id: b.id,
        defId: b.defId,
        owner: b.owner,
        tx: b.tx,
        ty: b.ty,
        hp: b.hp,
        maxHp: b.maxHp,
        hasFoundation: b.hasFoundation,
        buildProgress: b.buildProgress,
        attackCooldown: b.attackCooldown,
        trainingQueue: b.trainingQueue.map(q => ({ ...q })),
        isSpawnBlocked: b.isSpawnBlocked,
        hasWarnedSpawnBlocked: b.hasWarnedSpawnBlocked,
        customName: b.customName,
        customDescription: b.customDescription
      }));

    const serializedUnits: SerializedUnit[] = this.units
      .filter(u => u.hp > 0)
      .map(u => ({
        id: u.id,
        defId: u.defId,
        owner: u.owner,
        x: u.x,
        y: u.y,
        hp: u.hp,
        maxHp: u.maxHp,
        state: u.state,
        path: u.path.map(p => ({ ...p })),
        targetEntityId: u.targetEntityId,
        targetPosition: u.targetPosition ? { ...u.targetPosition } : null,
        targetMineCoord: u.targetMineCoord ? { ...u.targetMineCoord } : null,
        currentCargoType: u.currentCargoType,
        currentCargoAmount: u.currentCargoAmount,
        lastHarvestCoord: u.lastHarvestCoord ? { ...u.lastHarvestCoord } : null,
        lastCargoType: u.lastCargoType,
        targetDropoffBuildingId: u.targetDropoffBuildingId,
        isManualDropoffOrder: u.isManualDropoffOrder,
        harvestCooldown: u.harvestCooldown,
        harvestAnimationTimer: u.harvestAnimationTimer,
        attackCooldown: u.attackCooldown,
        isHalted: u.isHalted,
        isAttackMove: u.isAttackMove
      }));

    return {
      schemaVersion: BATTLE_SNAPSHOT_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      scenarioId: this.currentScenario.id,
      scenarioTitle: this.currentScenario.title,
      elapsedSeconds: this.objectiveManager?.stats?.elapsedSeconds ?? 0,
      nextEntityId: this.nextEntityId,
      hasWarnedWatchtower: this.hasWarnedWatchtower,
      camera: {
        x: this.camera.x,
        y: this.camera.y,
        zoom: this.camera.zoom
      },
      resources: { ...this.economy.resources },
      fogState: this.fogRenderer.serializeState(),
      veinReserves: this.tileRenderer.exportVeins(),
      decorations: this.decorations.map(d => ({ ...d })),
      buildings: serializedBuildings,
      units: serializedUnits,
      tactical: this.tacticalDirector.exportSnapshot(),
      wildlife: this.wildlifeDirector ? this.wildlifeDirector.exportSnapshot() : null,
      objectives: this.objectiveManager.exportSnapshot()
    };
  }

  private saveBattleToSlot(): boolean {
    if (!this.hasGameStarted || this.objectiveManager?.isGameOver) {
      return false;
    }
    const snapshot = this.captureBattleSnapshot();
    const ok = SaveManager.get().saveBattleSnapshot(snapshot);
    if (ok) {
      EventBus.get().emit('audio:objective_complete');
      EventBus.get().emit('advisor:message', {
        speaker: 'burna_khabir',
        text: `Battle chronicle inscribed! Progress in ${this.currentScenario.title} saved to your local slot.`,
        isAlert: false
      });
    }
    return ok;
  }

  private loadBattleFromSlot(): boolean {
    const save = SaveManager.get();
    const snapshot = save.getBattleSnapshot();
    if (!snapshot) {
      return false;
    }
    if (!save.isScenarioUnlocked(snapshot.scenarioId)) {
      alert('This saved battle belongs to a scenario that is currently locked.');
      return false;
    }

    if (snapshot.scenarioId === this.currentScenario?.id) {
      this.restoreBattleSnapshot(snapshot);
      return true;
    }

    // Different scenario: switch current scenario and reload with one-shot autoload flag
    save.setCurrentScenarioId(snapshot.scenarioId);
    save.requestAutoloadBattle();
    window.location.reload();
    return true;
  }

  private restoreBattleSnapshot(snapshot: BattleSnapshot): void {
    const mapW = this.currentScenario.map.width;
    const mapH = this.currentScenario.map.height;

    // 1. Rebuild deterministic base terrain & grid graph
    this.gridGraph.reset();
    this.setupScenarioTerrain(this.currentScenario, mapW, mapH);

    // 2. Restore exact remaining mineral veins and clear depleted ones
    this.tileRenderer.restoreVeins(snapshot.veinReserves || [], this.gridGraph);

    // 3. Restore trees, stumps, and boulders
    this.decorations = (snapshot.decorations || []).map(d => ({ ...d }));

    // 4. Restore buildings and rebuild grid occupancy / foundations
    this.buildings = [];
    for (const sb of snapshot.buildings) {
      const b = new BuildingEntity(sb.id, sb.defId, sb.owner, sb.tx, sb.ty, sb.hasFoundation, true);
      b.hp = sb.hp;
      b.maxHp = sb.maxHp;
      b.buildProgress = sb.buildProgress;
      b.attackCooldown = sb.attackCooldown;
      b.trainingQueue = (sb.trainingQueue || []).map(q => ({ ...q }));
      b.isSpawnBlocked = Boolean(sb.isSpawnBlocked);
      b.hasWarnedSpawnBlocked = Boolean(sb.hasWarnedSpawnBlocked);
      b.customName = sb.customName;
      b.customDescription = sb.customDescription;
      this.buildings.push(b);

      if (b.defId === 'cyclopean_slab') {
        this.gridGraph.setFoundation(b.tx, b.ty, b.def.width, b.def.height, true);
      } else {
        this.gridGraph.setBuildingOccupied(b.tx, b.ty, b.def.width, b.def.height, true);
        if (b.hasFoundation) {
          this.gridGraph.setFoundation(b.tx, b.ty, b.def.width, b.def.height, true);
        }
      }
    }

    // 5. Restore units and their FSM state
    this.units = [];
    for (const su of snapshot.units) {
      const u = new UnitEntity(su.id, su.defId, su.owner, su.x, su.y);
      u.hp = su.hp;
      u.maxHp = su.maxHp;
      u.state = su.state;
      u.path = (su.path || []).map(p => ({ ...p }));
      u.targetEntityId = su.targetEntityId ?? null;
      u.targetPosition = su.targetPosition ? { ...su.targetPosition } : null;
      u.targetMineCoord = su.targetMineCoord ? { ...su.targetMineCoord } : null;
      u.currentCargoType = su.currentCargoType ?? null;
      u.currentCargoAmount = su.currentCargoAmount ?? 0;
      u.lastHarvestCoord = su.lastHarvestCoord ? { ...su.lastHarvestCoord } : null;
      u.lastCargoType = su.lastCargoType ?? null;
      u.targetDropoffBuildingId = su.targetDropoffBuildingId ?? null;
      u.isManualDropoffOrder = Boolean(su.isManualDropoffOrder);
      u.harvestCooldown = su.harvestCooldown ?? 0;
      u.harvestAnimationTimer = su.harvestAnimationTimer ?? 0;
      u.attackCooldown = su.attackCooldown ?? 0;
      u.isHalted = Boolean(su.isHalted);
      u.isAttackMove = Boolean(su.isAttackMove);
      this.units.push(u);
    }

    // 6. Clear selections & transient visual FX
    this.selectedUnits = [];
    this.selectedBuilding = null;
    this.selectedVein = null;
    this.buildingToPlace = null;
    this.activeUnitCommand = 'move';
    this.isCommandManuallyArmed = false;
    this.combat.projectiles = [];
    this.floatingTexts = [];
    this.combatParticles = [];
    this.fallenWarriors = [];

    // 7. Restore entity counter & tutorial flags
    let maxExistingId = snapshot.nextEntityId || 1;
    for (const b of this.buildings) if (b.id >= maxExistingId) maxExistingId = b.id + 1;
    for (const u of this.units) if (u.id >= maxExistingId) maxExistingId = u.id + 1;
    this.nextEntityId = maxExistingId;
    this.hasWarnedWatchtower = Boolean(snapshot.hasWarnedWatchtower);

    // 8. Restore economy resources, storage capacity, and supply
    this.economy.resources = { ...snapshot.resources };
    this.economy.updateStorageCapacity(this.buildings);
    let totalCap = 10;
    let used = 0;
    for (const b of this.buildings) {
      if (b.owner === 'player' && b.buildProgress >= 1.0 && b.def.supplyProvided) {
        totalCap += b.def.supplyProvided;
      }
      if (b.owner === 'player') {
        for (const item of b.trainingQueue) {
          used += UNITS[item.unitDefId]?.supplyCost || 0;
        }
      }
    }
    for (const u of this.units) {
      if (u.owner === 'player') used += u.def.supplyCost;
    }
    this.economy.updateSupply(totalCap, used);
    EventBus.get().emit('economy:changed', this.economy.resources);
    EventBus.get().emit('economy:storage_changed', this.economy.storageMax);

    // 9. Restore Fog of War, Tactical Director, Wildlife Director, and Objectives
    this.fogRenderer.restoreState(snapshot.fogState);
    this.tacticalDirector.restoreSnapshot(snapshot.tactical);
    if (this.wildlifeDirector && snapshot.wildlife) {
      this.wildlifeDirector.restoreSnapshot(snapshot.wildlife, this.units, this.buildings);
    }
    this.objectiveManager.restoreSnapshot(snapshot.objectives);

    // 10. Restore Camera
    this.camera.zoom = snapshot.camera?.zoom ?? 0.85;
    this.camera.x = snapshot.camera?.x ?? 0;
    this.camera.y = snapshot.camera?.y ?? 0;
    this.camera.clamp();

    // 11. Refresh visuals & resume battle immediately
    this.closeAllModals();
    if (this.debriefingModal) this.debriefingModal.hide();
    this.hasGameStarted = true;
    this.isGamePaused = false;
    this.updateFogOfWar();
    this.refreshHUDSelection();
    this.audio.startBGM();
    EventBus.get().emit('audio:command');
    EventBus.get().emit('advisor:message', {
      speaker: 'burna_khabir',
      text: `Chronicle restored! Resuming command of ${this.currentScenario.title}.`,
      isAlert: false
    });
  }

  private exportSaveToFile(): void {
    const save = SaveManager.get();
    // If actively in a non-finished battle, export live state; otherwise export stored quick-save slot
    const liveBattle = (this.hasGameStarted && !this.objectiveManager?.isGameOver)
      ? this.captureBattleSnapshot()
      : undefined;
    const payload = save.buildExportedSaveFile(liveBattle);

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const filename = `ashes-of-bronze-save-${stamp}.json`;

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    EventBus.get().emit('audio:objective_complete');
  }

  private importSaveFromFile(jsonText: string): void {
    const save = SaveManager.get();
    const result = save.importSaveFileJson(jsonText);
    if (!result.ok) {
      alert(`Failed to import save file: ${result.error}`);
      return;
    }

    if (result.hasBattle && result.scenarioId) {
      this.loadBattleFromSlot();
    } else {
      window.location.reload();
    }
  }

  private resizeCanvas(): void {
    const parent = this.canvas.parentElement;
    if (parent) {
      this.canvas.width = parent.clientWidth;
      this.canvas.height = parent.clientHeight;
      if (this.camera) {
        this.camera.updateDimensions(this.canvas.width, this.canvas.height);
      }
    }
  }

  private setupStoneGorgesMap(w: number, h: number): void {
    // 1. Topography: 64x64 Rugged Taurus Mountain Gorges, Limestone Cliffs, and Defiles
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Deep zigzag canyon corridor connecting south (tx: 8..24, ty: 44..60) through center to north (tx: 40..58, ty: 4..20)
        let canyonX = 14;
        if (y < 44 && y >= 30) {
          canyonX = 14 + (44 - y) * 1.2;
        } else if (y < 30 && y >= 18) {
          canyonX = 31 + (30 - y) * 0.8;
        } else if (y < 18) {
          canyonX = 41 + (18 - y) * 0.6;
        }

        const distFromCanyon = Math.abs(x - canyonX);
        const isMainCanyon = distFromCanyon <= 4;
        const isCanyonShelf = distFromCanyon > 4 && distFromCanyon <= 7;

        // Secondary eastern tributary defile (connecting eastern border and Bastion Camp 2 at tx: 52, ty: 36)
        const isEastDefile = y >= 18 && y <= 40 && x >= 25 && x <= 62;
        // Secondary western ridge path for agile skirmishers
        const isWestPass = x >= 4 && x <= 8 && y >= 32 && y <= 48;

        // Northern Sacred Iron Sanctuary plateau (connecting northern border and Camp 1 at tx: 42, ty: 12)
        const isIronPlateau = y <= 16 && x >= 36 && x <= 60;

        // Southern Expedition base plateau
        const isBasePlateau = y >= 44 && y <= 60 && x >= 5 && x <= 24;

        // Mountain stream meandering along the canyon bed
        const isStream = isMainCanyon && Math.abs(x - canyonX) <= 1 && y % 4 !== 0;

        if (isIronPlateau || isBasePlateau) {
          this.tileRenderer.setTile(x, y, 'fertile_soil');
          this.gridGraph.setTileCost(x, y, 10);
        } else if (isStream) {
          this.tileRenderer.setTile(x, y, 'marsh');
          this.gridGraph.setTileCost(x, y, 14);
        } else if (isMainCanyon || isEastDefile || isWestPass) {
          this.tileRenderer.setTile(x, y, 'sand');
          this.gridGraph.setTileCost(x, y, 10);
        } else if (isCanyonShelf) {
          this.tileRenderer.setTile(x, y, 'plain');
          this.gridGraph.setTileCost(x, y, 12);
        } else {
          // Towering impassable limestone cliffs
          this.tileRenderer.setTile(x, y, 'cliff');
          this.gridGraph.setTileCost(x, y, 0);
        }
      }
    }

    // 2. Resource Deposits
    // High Mountain Copper Veins near the base (tx: 6..8, ty: 54..56)
    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(6 + dx, 54 + dy, 'vein_copper', 650);
        this.gridGraph.setTileCost(6 + dx, 54 + dy, 0);
      }
    }

    // Cyclopean Limestone Quarry (tx: 18..20, ty: 46..47)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(18 + dx, 46 + dy, 'vein_stone', 700);
        this.gridGraph.setTileCost(18 + dx, 46 + dy, 0);
      }
    }

    // Tiny scarce tin pocket (only 120 tin, last remnants)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.tileRenderer.setTile(10 + dx, 42 + dy, 'vein_tin', 120);
        this.gridGraph.setTileCost(10 + dx, 42 + dy, 0);
      }
    }

    // The Sacred Dark Stones: Massive Hematite Iron Ore Field in Northern Sanctuary (tx: 46..49, ty: 8..11)
    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx < 4; dx++) {
        this.tileRenderer.setTile(46 + dx, 8 + dy, 'vein_iron', 850);
        this.gridGraph.setTileCost(46 + dx, 8 + dy, 0);
      }
    }

    // Scatter Mountain Pine and Hardy Cedars
    this.decorations = [];
    for (let i = 0; i < 60; i++) {
      const tx = Math.floor((Math.sin(i * 14.1) * 0.5 + 0.5) * (w - 12)) + 6;
      const ty = Math.floor((Math.cos(i * 21.7) * 0.5 + 0.5) * (h - 12)) + 6;
      const distBase = Math.hypot(tx - 12, ty - 50);
      const tile = this.tileRenderer.getTile(tx, ty);
      if ((tile === 'plain' || tile === 'sand' || tile === 'fertile_soil') && distBase > 6) {
        this.decorations.push({ x: tx + 0.5, y: ty + 0.5, type: 'cedar', current: 240, max: 240 });
      }
    }

    // Scatter Natural Mountain Limestone Boulders along canyon floors and scree shelves
    for (let i = 0; i < 40; i++) {
      const tx = Math.floor((Math.sin(i * 31.7 + 2.1) * 0.5 + 0.5) * (w - 10)) + 5;
      const ty = Math.floor((Math.cos(i * 43.3 + 1.9) * 0.5 + 0.5) * (h - 10)) + 5;
      const distBase = Math.hypot(tx - 14, ty - 48);
      const tile = this.tileRenderer.getTile(tx, ty);
      if ((tile === 'sand' || tile === 'plain') && distBase > 5) {
        this.decorations.push({ x: tx + 0.5, y: ty + 0.5, type: 'boulder', current: 0, max: 0 });
      }
    }
  }

  private setupOrontesBorderlandsMap(w: number, h: number): void {
    // 1. Topography: 64x64 Winding Orontes River Valley, Rocky Defiles & Border Farmlands
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Northern mountain barrier & gorges
        const isNorthRidge = y < 5 && !(x >= 28 && x <= 36);
        // Eastern rocky ridges
        const isEastRidge = x >= w - 6 && (y < 24 || y > 40);
        // Central craggy bluffs separating river arms
        const isCentralBluff = (x >= 28 && x <= 32 && y >= 14 && y <= 20) || (x >= 44 && x <= 47 && y >= 34 && y <= 38);

        // The Orontes River: curves across the map from northwest to center-east
        const riverY = Math.floor(22 + Math.sin(x * 0.12) * 5 + (x * 0.1));
        const isRiverChannel = Math.abs(y - riverY) <= 2;

        // Fords: shallow stone crossings where infantry and chariots can cross the river
        const isWestFord = x >= 12 && x <= 15 && Math.abs(y - riverY) <= 2;
        const isCenterFord = x >= 32 && x <= 35 && Math.abs(y - riverY) <= 2;
        const isEastFord = x >= 50 && x <= 53 && Math.abs(y - riverY) <= 2;
        const isFord = isWestFord || isCenterFord || isEastFord;

        // Riverbanks and alluvial floodplains
        const isRiverbank = Math.abs(y - riverY) >= 3 && Math.abs(y - riverY) <= 5;
        // Southern fertile plain where player kingdom cultivates wheat
        const isSouthPlain = y > 32 && y < 58 && x > 8 && x < 54;

        if (isRiverChannel && !isFord) {
          this.tileRenderer.setTile(x, y, 'water');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (isNorthRidge || isEastRidge || isCentralBluff) {
          this.tileRenderer.setTile(x, y, 'cliff');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (isFord) {
          // Shallow stony gravel ford
          this.tileRenderer.setTile(x, y, 'sand');
          this.gridGraph.setTileCost(x, y, 12);
        } else if (isRiverbank || isSouthPlain) {
          // Fertile alluvium
          this.tileRenderer.setTile(x, y, 'fertile_soil');
          this.gridGraph.setTileCost(x, y, 10);
        } else {
          this.tileRenderer.setTile(x, y, 'plain');
          this.gridGraph.setTileCost(x, y, 10);
        }
      }
    }

    // 2. Resource Deposits
    // Copper Veins in southwestern foothills (tx: 8..10, ty: 48..50)
    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(8 + dx, 48 + dy, 'vein_copper', 750);
        this.gridGraph.setTileCost(8 + dx, 48 + dy, 0);
      }
    }

    // Limestone Quarry south of the river (tx: 24..26, ty: 50..51)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(24 + dx, 50 + dy, 'vein_stone', 700);
        this.gridGraph.setTileCost(24 + dx, 50 + dy, 0);
      }
    }

    // Abandoned exhausted tin pit (scarce: only 180 tin total, reflects Act II collapse)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.tileRenderer.setTile(30 + dx, 38 + dy, 'vein_tin', 180);
        this.gridGraph.setTileCost(30 + dx, 38 + dy, 0);
      }
    }

    // First Dark Stones / Iron Ore deposit discovered in northern high cliff (tx: 45..46, ty: 6..7)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.tileRenderer.setTile(45 + dx, 6 + dy, 'vein_iron', 500);
        this.gridGraph.setTileCost(45 + dx, 6 + dy, 0);
      }
    }

    // Scatter Cedar and Olive trees
    this.decorations = [];
    for (let i = 0; i < 70; i++) {
      const tx = Math.floor((Math.sin(i * 17.3) * 0.5 + 0.5) * (w - 10)) + 5;
      const ty = Math.floor((Math.cos(i * 23.1) * 0.5 + 0.5) * (h - 10)) + 5;
      const distPlayer = Math.hypot(tx - 16, ty - 42);
      const tile = this.tileRenderer.getTile(tx, ty);
      if ((tile === 'plain' || tile === 'fertile_soil') && distPlayer > 7) {
        this.decorations.push({ x: tx + 0.5, y: ty + 0.5, type: 'cedar', current: 240, max: 240 });
      }
    }
  }

  private setupIronDawnMap(w: number, h: number): void {
    // 1. Topography: Western Mediterranean Sea Coast, Northern Estuary, Elevated Citadel Plateau, and Eastern Gorges
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const isWater = x < 8 || (y < 6 && x < 24);
        const isBeach = (x >= 8 && x <= 12 && y >= 6) || (y >= 6 && y <= 9 && x < 24);

        // Sea cliffs buffering the shore from the high interior, with defended breach paths
        const isBeachBreach = (y >= 14 && y <= 18) || (y >= 46 && y <= 50);
        const isSeaCliff = (x >= 13 && x <= 16 && y >= 6) && !isBeachBreach;

        // Southern precipice border
        const isSouthCliff = y >= h - 4;

        // Northern mountains bordering the landing estuary
        const isNorthGorge = (x >= 38 && x <= 46) && y <= 14;
        const isNorthCliff = y < 5 && !isNorthGorge;

        // Eastern mountain ridges bordering the invasion pass
        const isEastPass = (y >= 32 && y <= 40) && x >= w - 14;
        const isEastCliff = x >= w - 6 && !isEastPass;

        // Citadel defile barriers (craggy limestone bluffs framing the southwest player plateau)
        const isCitadelCliff = (x >= 30 && x <= 33 && y >= 44 && y <= 52) ||
                               (x >= 18 && x <= 22 && y >= 32 && y <= 35);

        if (isWater) {
          this.tileRenderer.setTile(x, y, 'water');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (isSeaCliff || isSouthCliff || isNorthCliff || isEastCliff || isCitadelCliff) {
          this.tileRenderer.setTile(x, y, 'cliff');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (isBeach) {
          this.tileRenderer.setTile(x, y, 'sand');
          this.gridGraph.setTileCost(x, y, 10);
        } else if (x >= 16 && x <= 28 && y >= 38 && y <= 48) {
          // Inner paved sanctuary of the Iron Citadel
          this.tileRenderer.setTile(x, y, 'fertile_soil');
          this.gridGraph.setTileCost(x, y, 10);
        } else {
          this.tileRenderer.setTile(x, y, 'plain');
          this.gridGraph.setTileCost(x, y, 10);
        }
      }
    }

    // 2. Resource Deposits
    // Iron Veins in the Citadel bluff (tx: 14..16, ty: 48..49) and northern bluffs (tx: 28..30, ty: 35..36)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(14 + dx, 48 + dy, 'vein_iron', 950);
        this.gridGraph.setTileCost(14 + dx, 48 + dy, 0);
        this.tileRenderer.setTile(28 + dx, 35 + dy, 'vein_iron', 950);
        this.gridGraph.setTileCost(28 + dx, 35 + dy, 0);
      }
    }

    // Cyclopean Limestone Quarry (tx: 18..20, ty: 52..53)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(18 + dx, 52 + dy, 'vein_stone', 900);
        this.gridGraph.setTileCost(18 + dx, 52 + dy, 0);
      }
    }

    // Copper Veins (tx: 24..26, ty: 48..49)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(24 + dx, 48 + dy, 'vein_copper', 800);
        this.gridGraph.setTileCost(24 + dx, 48 + dy, 0);
      }
    }

    // 3. Scatter Cedars and Megalithic Limestone Boulders
    this.decorations = [];
    for (let i = 0; i < 65; i++) {
      const tx = Math.floor((Math.sin(i * 19.7) * 0.5 + 0.5) * (w - 12)) + 6;
      const ty = Math.floor((Math.cos(i * 27.3) * 0.5 + 0.5) * (h - 12)) + 6;
      const distPlayer = Math.hypot(tx - 20, ty - 42);
      const tile = this.tileRenderer.getTile(tx, ty);
      if ((tile === 'plain' || tile === 'fertile_soil') && distPlayer > 6) {
        this.decorations.push({ x: tx + 0.5, y: ty + 0.5, type: 'cedar', current: 250, max: 250 });
      }
    }

    // Natural 2.5D limestone boulders along mountain approaches
    const boulderCoords = [
      { tx: 29, ty: 34 }, { tx: 31, ty: 35 }, { tx: 33, ty: 36 },
      { tx: 35, ty: 41 }, { tx: 36, ty: 45 }, { tx: 37, ty: 47 },
      { tx: 47, ty: 14 }, { tx: 49, ty: 16 }, { tx: 50, ty: 33 },
      { tx: 55, ty: 39 }, { tx: 56, ty: 41 }, { tx: 27, ty: 50 },
      { tx: 29, ty: 52 }, { tx: 17, ty: 35 }, { tx: 19, ty: 33 }
    ];
    for (const b of boulderCoords) {
      if (b.tx < w && b.ty < h && this.tileRenderer.getTile(b.tx, b.ty) === 'plain') {
        this.decorations.push({ x: b.tx + 0.5, y: b.ty + 0.5, type: 'boulder', current: 0, max: 0 });
      }
    }
  }

  private setupUgaritRuinsMap(w: number, h: number): void {
    // 1. Topography: Western Coastline & Seashore + Flaming Ruins of Ugarit Acropolis
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const isWater = x < 7;
        const isBeach = x >= 7 && x <= 13;

        // Sea cliffs and breaches connecting the shore to the ruined plateau
        const isBreach = (y >= 12 && y <= 18) || (y >= 24 && y <= 34) || (y >= 44 && y <= 48);
        const isSeaCliff = (x >= 14 && x <= 17) && !isBreach;

        // Northern gorge/ravines where enemy overland forces advance
        const isNorthRavine = (x >= 24 && x <= 34) && y <= 14;
        const isNorthCliff = y < 5 && !isNorthRavine;

        // Eastern hills / mountains
        const isEastRidge = x >= w - 5 && (y < 22 || y > 34);

        // Southern mountains
        const isSouthRidge = y >= h - 4;

        // Megalithic ruined palace walls and broken stone blocks
        const isRuinsMasonry = (x >= 38 && x <= 41 && y >= 8 && y <= 15) || (x >= 18 && x <= 20 && y >= 36 && y <= 42);

        if (isWater) {
          this.tileRenderer.setTile(x, y, 'water');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (isSeaCliff || isNorthCliff || isEastRidge || isSouthRidge || isRuinsMasonry) {
          this.tileRenderer.setTile(x, y, 'cliff');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (isBeach) {
          this.tileRenderer.setTile(x, y, 'sand');
          this.gridGraph.setTileCost(x, y, 10);
        } else if (x >= 24 && x <= 33 && y >= 24 && y <= 33) {
          // Inner paved sanctuary of the Royal Cuneiform Library
          this.tileRenderer.setTile(x, y, 'fertile_soil');
          this.gridGraph.setTileCost(x, y, 10);
        } else {
          this.tileRenderer.setTile(x, y, 'plain');
          this.gridGraph.setTileCost(x, y, 10);
        }
      }
    }

    // 2. Resource Deposits
    // Rich Copper Veins on the eastern slopes (tx: 40..42, ty: 25..27)
    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(40 + dx, 25 + dy, 'vein_copper', 850);
        this.gridGraph.setTileCost(40 + dx, 25 + dy, 0);
      }
    }

    // Stone quarry from broken palace megaliths (tx: 22..24, ty: 38..39)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(22 + dx, 38 + dy, 'vein_stone', 600);
        this.gridGraph.setTileCost(22 + dx, 38 + dy, 0);
      }
    }

    // Merchant Cache / Ruined Bronze & Tin Vault (tx: 34..35, ty: 18..19)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.tileRenderer.setTile(34 + dx, 18 + dy, 'vein_tin', 250);
        this.gridGraph.setTileCost(34 + dx, 18 + dy, 0);
      }
    }

    // 3. Cedar and Olive Tree Groves across the Ruins of Ugarit for Timber
    this.decorations = [];
    const treeCoords: Array<{ x: number; y: number }> = [];

    // Courtyard grove near the player's base (x: 20..26, ty: 22..27)
    for (let i = 0; i < 16; i++) {
      const tx = 20 + Math.floor((Math.sin(i * 1.9) * 0.5 + 0.5) * 6);
      const ty = 22 + Math.floor((Math.cos(i * 2.2) * 0.5 + 0.5) * 5);
      treeCoords.push({ x: tx, y: ty });
    }

    // Southern ruined district groves (x: 25..37, y: 36..46)
    for (let i = 0; i < 22; i++) {
      const tx = 25 + Math.floor((Math.sin(i * 1.5) * 0.5 + 0.5) * 12);
      const ty = 36 + Math.floor((Math.cos(i * 2.5) * 0.5 + 0.5) * 10);
      treeCoords.push({ x: tx, y: ty });
    }

    // Eastern fertile groves (x: 36..48, y: 20..32)
    for (let i = 0; i < 24; i++) {
      const tx = 36 + Math.floor((Math.sin(i * 2.1) * 0.5 + 0.5) * 12);
      const ty = 20 + Math.floor((Math.cos(i * 1.7) * 0.5 + 0.5) * 12);
      treeCoords.push({ x: tx, y: ty });
    }

    // Northern ravine perimeter grove (x: 22..28, y: 10..18)
    for (let i = 0; i < 16; i++) {
      const tx = 22 + Math.floor((Math.sin(i * 2.4) * 0.5 + 0.5) * 6);
      const ty = 10 + Math.floor((Math.cos(i * 1.8) * 0.5 + 0.5) * 8);
      treeCoords.push({ x: tx, y: ty });
    }

    const placed = new Set<string>();
    for (const pos of treeCoords) {
      const key = `${pos.x},${pos.y}`;
      if (placed.has(key)) continue;
      // Ensure we don't spawn trees on veins or cliffs or water
      const tile = this.tileRenderer.getTile(pos.x, pos.y);
      if (tile === 'plain' || tile === 'fertile_soil') {
        placed.add(key);
        this.decorations.push({
          x: pos.x + 0.5,
          y: pos.y + 0.5,
          type: 'cedar',
          current: 240,
          max: 240
        });
      }
    }
  }

  private setupNightSiegeMap(w: number, h: number): void {
    // 1. Topography: Western Sea & Beach + Fortified Citadel Plateau
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Deep water on the western margin
        const isWater = x < 7;
        // Sandy landing beach
        const isBeach = x >= 7 && x <= 14;

        // Natural breaches and ascents connecting the western beach to the plateau:
        // Northern beach ascent (y: 10..16), central Sea Gate breach (y: 22..35), southern coastal defile (y: 40..46)
        const isBeachAscent = (y >= 10 && y <= 16) || (y >= 22 && y <= 35) || (y >= 40 && y <= 46);
        const isSeaCliff = (x >= 15 && x <= 19) && !isBeachAscent;

        // Northern mountain range with North Gorge at x: 25..37
        const isNorthGorge = (x >= 25 && x <= 37) && y <= 15;
        const isNorthRidge = y < 5 && !isNorthGorge;

        // Eastern mountain range with East Pass at y: 25..31
        const isEastPass = (y >= 25 && y <= 31) && x >= 46;
        const isEastRidge = x >= w - 4 && !isEastPass;

        // Southern mountains
        const isSouthRidge = y >= h - 4;

        // Internal natural rocky formations flanking the plateau
        const isNorthPlateauFlank = (x >= 20 && x <= 23 && y >= 8 && y <= 18);
        const isSouthPlateauFlank = (x >= 18 && x <= 22 && y >= 38 && y <= 48);
        const isEastPlateauSpur = (x >= 42 && x <= 45 && y >= 12 && y <= 22);

        if (isWater) {
          this.tileRenderer.setTile(x, y, 'water');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (isSeaCliff || isNorthRidge || isEastRidge || isSouthRidge || isNorthPlateauFlank || isSouthPlateauFlank || isEastPlateauSpur) {
          this.tileRenderer.setTile(x, y, 'cliff');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (isBeach) {
          this.tileRenderer.setTile(x, y, 'sand');
          this.gridGraph.setTileCost(x, y, 10);
        } else if (x >= 24 && x <= 33 && y >= 24 && y <= 33) {
          // Inner fortified sacred courtyard around the Megaron
          this.tileRenderer.setTile(x, y, 'fertile_soil');
          this.gridGraph.setTileCost(x, y, 10);
        } else {
          // Plateau and approaches: solid dry ground
          this.tileRenderer.setTile(x, y, 'plain');
          this.gridGraph.setTileCost(x, y, 10);
        }
      }
    }

    // 2. Resource Veins within the Citadel Periphery
    // Copper veins near bronze foundry (tx: 35..37, ty: 25..27)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(35 + dx, 25 + dy, 'vein_copper', 750);
        this.gridGraph.setTileCost(35 + dx, 25 + dy, 0);
      }
    }

    // Tin (Cassiterite) veins on southern slope (tx: 35..37, ty: 32..34)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.tileRenderer.setTile(35 + dx, 32 + dy, 'vein_tin', 450);
        this.gridGraph.setTileCost(35 + dx, 32 + dy, 0);
      }
    }

    // Limestone stone quarries (tx: 23..25, ty: 35..36)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(23 + dx, 35 + dy, 'vein_stone', 900);
        this.gridGraph.setTileCost(23 + dx, 35 + dy, 0);
      }
    }

    // 3. Abundant Cedar Groves in Citadel Courtyards, Plains & Ravines for Timber
    this.decorations = [];
    const treeCoords: Array<{ x: number; y: number }> = [];

    // Inner courtyard grove right next to player's base (x: 21..27, y: 22..27)
    for (let i = 0; i < 18; i++) {
      const tx = 21 + Math.floor((Math.sin(i * 1.9) * 0.5 + 0.5) * 6);
      const ty = 22 + Math.floor((Math.cos(i * 2.2) * 0.5 + 0.5) * 5);
      treeCoords.push({ x: tx, y: ty });
    }

    // Southern highland grove (x: 26..38, y: 36..46)
    for (let i = 0; i < 24; i++) {
      const tx = 26 + Math.floor((Math.sin(i * 1.5) * 0.5 + 0.5) * 12);
      const ty = 36 + Math.floor((Math.cos(i * 2.5) * 0.5 + 0.5) * 10);
      treeCoords.push({ x: tx, y: ty });
    }

    // Eastern fertile groves (x: 36..48, y: 20..32)
    for (let i = 0; i < 24; i++) {
      const tx = 36 + Math.floor((Math.sin(i * 2.1) * 0.5 + 0.5) * 12);
      const ty = 20 + Math.floor((Math.cos(i * 1.7) * 0.5 + 0.5) * 12);
      treeCoords.push({ x: tx, y: ty });
    }

    // North plateau grove (x: 22..28, y: 10..18)
    for (let i = 0; i < 16; i++) {
      const tx = 22 + Math.floor((Math.sin(i * 2.4) * 0.5 + 0.5) * 6);
      const ty = 10 + Math.floor((Math.cos(i * 1.8) * 0.5 + 0.5) * 8);
      treeCoords.push({ x: tx, y: ty });
    }

    const placed = new Set<string>();
    for (const pos of treeCoords) {
      const key = `${pos.x},${pos.y}`;
      if (placed.has(key)) continue;
      const tile = this.tileRenderer.getTile(pos.x, pos.y);
      if (tile === 'plain' || tile === 'fertile_soil') {
        placed.add(key);
        this.decorations.push({
          x: pos.x + 0.5,
          y: pos.y + 0.5,
          type: 'cedar',
          current: 240,
          max: 240
        });
      }
    }
  }

  private setupCedarPassMap(w: number, h: number): void {
    // 1. Base topography: Highland mountain defiles and central chariot plains
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Northern Mountain Wall with North Pass at x: 25..31
        const isNorthPass = (x >= 25 && x <= 31) && y <= 4;
        const isNorthWall = y < 4 && !isNorthPass;

        // Eastern Mountain Wall with East Pass at y: 23..29
        const isEastPass = (y >= 23 && y <= 29) && x >= w - 5;
        const isEastWall = x >= w - 4 && !isEastPass;

        // Western Crags with Plateau Gate at y: 23..29
        const isWestGate = (y >= 23 && y <= 29) && x < 4;
        const isWestWall = x < 4 && !isWestGate;

        // Southern Mountain Ridge
        const isSouthWall = y >= h - 4;

        // Internal rocky spurs shaping tactical valleys
        const isNorthSpur = (x >= 21 && x <= 24 && y >= 7 && y <= 13);
        const isSouthSpur = (x >= 35 && x <= 39 && y >= 35 && y <= 41);

        if (isNorthWall || isEastWall || isWestWall || isSouthWall || isNorthSpur || isSouthSpur) {
          this.tileRenderer.setTile(x, y, 'cliff');
          this.gridGraph.setTileCost(x, y, 0);
        } else if ((x >= 22 && x <= 28 && y >= 20 && y <= 32)) {
          // Fertile alluvial loam around the central mountain springs
          this.tileRenderer.setTile(x, y, 'fertile_soil');
          this.gridGraph.setTileCost(x, y, 10);
        } else {
          // Broad highland plain: fast speed (1.0), optimal for 2-horse war chariot skirmishing
          this.tileRenderer.setTile(x, y, 'plain');
          this.gridGraph.setTileCost(x, y, 10);
        }
      }
    }

    // 2. Copper resource nodes east of the player's foundry (6 tiles, 650 copper each)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(23 + dx, 28 + dy, 'vein_copper', 650);
        this.gridGraph.setTileCost(23 + dx, 28 + dy, 0);
      }
    }

    // 3. Rare Tin (Cassiterite) veins:
    // South-west vein near base (4 tiles, 350 tin each)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.tileRenderer.setTile(19 + dx, 33 + dy, 'vein_tin', 350);
        this.gridGraph.setTileCost(19 + dx, 33 + dy, 0);
      }
    }
    // Highland mountain tin vein in the north defile (4 tiles, 400 tin each)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.tileRenderer.setTile(34 + dx, 15 + dy, 'vein_tin', 400);
        this.gridGraph.setTileCost(34 + dx, 15 + dy, 0);
      }
    }

    // 4. Limestone Stone Quarries (for Cyclopean Slabs, Stables, and Towers)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(11 + dx, 19 + dy, 'vein_stone', 800);
        this.gridGraph.setTileCost(11 + dx, 19 + dy, 0);
      }
    }

    // 5. Scatter Dense Groves of Mediterranean Cedar Trees (Ancient Lebanon Forests)
    // Timber is a critical primary objective: provide abundant cedar trees (240 Timber each)
    this.decorations = [];
    const treeCoords: Array<{ x: number; y: number }> = [];

    // Grove 1: Northwest highland groves (x: 7..19, y: 5..17)
    for (let i = 0; i < 22; i++) {
      const tx = 7 + Math.floor((Math.sin(i * 1.7) * 0.5 + 0.5) * 12);
      const ty = 5 + Math.floor((Math.cos(i * 2.3) * 0.5 + 0.5) * 12);
      treeCoords.push({ x: tx, y: ty });
    }

    // Grove 2: Northeast groves surrounding the Ambush Camp (x: 38..49, y: 6..16)
    for (let i = 0; i < 20; i++) {
      const tx = 38 + Math.floor((Math.sin(i * 2.1) * 0.5 + 0.5) * 11);
      const ty = 6 + Math.floor((Math.cos(i * 1.9) * 0.5 + 0.5) * 10);
      if (!(tx >= 43 && tx <= 45 && ty >= 9 && ty <= 11)) { // Leave space for ambush tower
        treeCoords.push({ x: tx, y: ty });
      }
    }

    // Grove 3: Southern mountain foothills (x: 20..38, y: 38..48)
    for (let i = 0; i < 24; i++) {
      const tx = 20 + Math.floor((Math.sin(i * 1.3) * 0.5 + 0.5) * 18);
      const ty = 38 + Math.floor((Math.cos(i * 2.7) * 0.5 + 0.5) * 10);
      treeCoords.push({ x: tx, y: ty });
    }

    // Grove 4: Eastern valley fringes (x: 42..49, y: 20..35)
    for (let i = 0; i < 18; i++) {
      const tx = 42 + Math.floor((Math.sin(i * 2.9) * 0.5 + 0.5) * 7);
      const ty = 20 + Math.floor((Math.cos(i * 1.5) * 0.5 + 0.5) * 15);
      treeCoords.push({ x: tx, y: ty });
    }

    const placed = new Set<string>();
    for (const pos of treeCoords) {
      const key = `${pos.x},${pos.y}`;
      if (placed.has(key)) continue;
      const tile = this.tileRenderer.getTile(pos.x, pos.y);
      const distPlayer = Math.hypot(pos.x - 16, pos.y - 26);
      if ((tile === 'plain' || tile === 'fertile_soil') && distPlayer > 4.5) {
        placed.add(key);
        this.decorations.push({ x: pos.x + 0.5, y: pos.y + 0.5, type: 'cedar', current: 240, max: 240 });
      }
    }
  }

  private setupLevantineMap(w: number, h: number): void {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Western sea belt (Sea Peoples naval approach vector)
        if (x < 6) {
          this.tileRenderer.setTile(x, y, 'water');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (x < 9) {
          this.tileRenderer.setTile(x, y, 'sand');
          this.gridGraph.setTileCost(x, y, 14);
        } else {
          this.tileRenderer.setTile(x, y, 'plain');
          this.gridGraph.setTileCost(x, y, 10);
        }
      }
    }

    // Copper resource nodes east of the base (9 tiles, 600 copper each)
    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(22 + dx, 26 + dy, 'vein_copper', 600);
        this.gridGraph.setTileCost(22 + dx, 26 + dy, 0);
      }
    }

    // Rare Tin (Cassiterite) nodes northeast of the settlement (4 tiles, 300 tin each)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.tileRenderer.setTile(20 + dx, 14 + dy, 'vein_tin', 300);
        this.gridGraph.setTileCost(20 + dx, 14 + dy, 0);
      }
    }

    // Cyclopean Limestone / Stone Quarry nodes north of the settlement (3x2 tiles, 800 stone each)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(25 + dx, 10 + dy, 'vein_stone', 800);
        this.gridGraph.setTileCost(25 + dx, 10 + dy, 0);
      }
    }

    // Scatter Mediterranean Cedar Trees across the landscape (each tree has 240 Timber)
    this.decorations = [];
    for (let i = 0; i < 55; i++) {
      const tx = Math.floor((Math.sin(i * 13.7) * 0.5 + 0.5) * (w - 6)) + 8;
      const ty = Math.floor((Math.cos(i * 19.3) * 0.5 + 0.5) * (h - 6)) + 3;
      const distPlayer = Math.hypot(tx - 12, ty - 28);
      if (this.tileRenderer.getTile(tx, ty) === 'plain' && distPlayer > 6) {
        this.decorations.push({ x: tx + 0.5, y: ty + 0.5, type: 'cedar', current: 240, max: 240 });
      }
    }
  }

  private setupUgaritShallowsMap(w: number, h: number): void {
    // 1. Base terrain generation: Tidal shallows, sandbars, and rocky reefs in the west
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < 6) {
          // Deep western open sea (where Shardana skiffs emerge)
          this.tileRenderer.setTile(x, y, 'water');
          this.gridGraph.setTileCost(x, y, 0);
        } else if (x < 26) {
          // Treacherous coastal tidal flats: sandbars, shallow marshy channels, and cliffs
          const noise = Math.sin(x * 0.42) * Math.cos(y * 0.38) + Math.sin((x + y) * 0.28);
          if (noise > 0.45) {
            // Emerged sandbars / sandy shoals
            this.tileRenderer.setTile(x, y, 'sand');
            this.gridGraph.setTileCost(x, y, 14);
          } else if (noise > 0.05) {
            // Shallow tidal marsh/mud flat (wadeable by infantry and donkeys)
            this.tileRenderer.setTile(x, y, 'marsh');
            this.gridGraph.setTileCost(x, y, 18);
          } else if (noise < -0.85 && (x === 12 || x === 18 || x === 22)) {
            // Jagged reef outcrops / cyclopean rocks
            this.tileRenderer.setTile(x, y, 'cliff');
            this.gridGraph.setTileCost(x, y, 0);
          } else {
            // Tidal water channels (impassable without wading shallows)
            this.tileRenderer.setTile(x, y, 'water');
            this.gridGraph.setTileCost(x, y, 0);
          }
        } else if (x < 30) {
          // Coastal beach dunes connecting to the mainland
          this.tileRenderer.setTile(x, y, 'sand');
          this.gridGraph.setTileCost(x, y, 14);
        } else {
          // Mainland Levantine terrace
          this.tileRenderer.setTile(x, y, 'plain');
          this.gridGraph.setTileCost(x, y, 10);
        }
      }
    }

    // 2. Clear safe wading causeways to the 3 stranded merchant galleys
    const ensureWadingPath = (startX: number, endX: number, pathY: number) => {
      for (let x = startX; x <= endX; x++) {
        const cur = this.tileRenderer.getTile(x, pathY);
        if (cur === 'water' || cur === 'cliff') {
          this.tileRenderer.setTile(x, pathY, 'sand');
          this.gridGraph.setTileCost(x, pathY, 14);
        }
      }
    };
    ensureWadingPath(12, 32, 14);
    ensureWadingPath(8, 32, 27);
    ensureWadingPath(12, 32, 42);

    // 3. Stranded Shipwreck #1 (North Reef: x: 13..16, y: 12..15)
    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(13 + dx, 12 + dy, 'sand');
        this.gridGraph.setTileCost(13 + dx, 12 + dy, 14);
      }
    }
    this.tileRenderer.setTile(14, 13, 'vein_tin', 450);
    this.gridGraph.setTileCost(14, 13, 0);
    this.tileRenderer.setTile(15, 13, 'vein_tin', 450);
    this.gridGraph.setTileCost(15, 13, 0);
    this.tileRenderer.setTile(14, 14, 'vein_copper', 700);
    this.gridGraph.setTileCost(14, 14, 0);
    this.tileRenderer.setTile(15, 14, 'vein_copper', 700);
    this.gridGraph.setTileCost(15, 14, 0);

    // 4. Stranded Shipwreck #2 (Central Reef: x: 9..12, y: 26..29)
    for (let dy = 0; dy < 4; dy++) {
      for (let dx = 0; dx < 4; dx++) {
        this.tileRenderer.setTile(9 + dx, 26 + dy, 'sand');
        this.gridGraph.setTileCost(9 + dx, 26 + dy, 14);
      }
    }
    this.tileRenderer.setTile(10, 27, 'vein_tin', 500);
    this.gridGraph.setTileCost(10, 27, 0);
    this.tileRenderer.setTile(11, 27, 'vein_tin', 500);
    this.gridGraph.setTileCost(11, 27, 0);
    this.tileRenderer.setTile(10, 28, 'vein_copper', 800);
    this.gridGraph.setTileCost(10, 28, 0);
    this.tileRenderer.setTile(11, 28, 'vein_copper', 800);
    this.gridGraph.setTileCost(11, 28, 0);

    // 5. Stranded Shipwreck #3 (South Reef: x: 13..16, y: 41..44)
    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(13 + dx, 41 + dy, 'sand');
        this.gridGraph.setTileCost(13 + dx, 41 + dy, 14);
      }
    }
    this.tileRenderer.setTile(14, 42, 'vein_tin', 450);
    this.gridGraph.setTileCost(14, 42, 0);
    this.tileRenderer.setTile(15, 42, 'vein_tin', 450);
    this.gridGraph.setTileCost(15, 42, 0);
    this.tileRenderer.setTile(14, 43, 'vein_copper', 750);
    this.gridGraph.setTileCost(14, 43, 0);
    this.tileRenderer.setTile(15, 43, 'vein_copper', 750);
    this.gridGraph.setTileCost(15, 43, 0);

    // 6. Mainland Stone Quarry & Copper Reserves east of Player Outpost
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        this.tileRenderer.setTile(46 + dx, 16 + dy, 'vein_stone', 900);
        this.gridGraph.setTileCost(46 + dx, 16 + dy, 0);
      }
    }
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.tileRenderer.setTile(46 + dx, 34 + dy, 'vein_copper', 650);
        this.gridGraph.setTileCost(46 + dx, 34 + dy, 0);
      }
    }

    // 7. Scatter Cedar Trees across the mainland plateau
    this.decorations = [];
    for (let i = 0; i < 65; i++) {
      const tx = Math.floor((Math.sin(i * 11.3) * 0.5 + 0.5) * (w - 33)) + 31;
      const ty = Math.floor((Math.cos(i * 17.7) * 0.5 + 0.5) * (h - 6)) + 3;
      const distPlayer = Math.hypot(tx - 36, ty - 26);
      if (this.tileRenderer.getTile(tx, ty) === 'plain' && distPlayer > 6) {
        this.decorations.push({ x: tx + 0.5, y: ty + 0.5, type: 'cedar', current: 240, max: 240 });
      }
    }
  }

  private canPlaceBuilding(defId: string, tx: number, ty: number): boolean {
    const bDef = BUILDINGS[defId];
    if (!bDef) return false;

    if (!this.gridGraph.isInBounds(tx, ty) || !this.gridGraph.isInBounds(tx + bDef.width - 1, ty + bDef.height - 1)) {
      return false;
    }

    for (let dy = 0; dy < bDef.height; dy++) {
      for (let dx = 0; dx < bDef.width; dx++) {
        const curX = tx + dx;
        const curY = ty + dy;

        const tile = this.tileRenderer.getTile(curX, curY);
        // Deep water or cliffs are strictly impassable for all construction
        if (tile === 'water' || tile === 'cliff') return false;

        // Resource veins (copper, tin, iron) cannot be built over
        if (tile === 'vein_copper' || tile === 'vein_tin' || tile === 'vein_iron') return false;

        if (defId === 'cyclopean_slab') {
          // Cannot build slab if slab is already paved
          if (this.gridGraph.hasFoundation(curX, curY)) return false;
          // Cannot build slab underneath an existing building
          if (this.gridGraph.isBuildingOccupied(curX, curY)) return false;
        } else {
          // Non-slab buildings cannot overlap another building
          if (this.gridGraph.isBuildingOccupied(curX, curY)) return false;
        }
      }
    }
    return true;
  }

  private spawnBuilding(defId: string, owner: any, tx: number, ty: number, isInstant: boolean = false): BuildingEntity {
    const bDef = BUILDINGS[defId] || BUILDINGS['barracks'];
    const hasFoundation = this.gridGraph.hasFoundationArea(tx, ty, bDef.width, bDef.height);
    const b = new BuildingEntity(this.nextEntityId++, defId, owner, tx, ty, hasFoundation, isInstant);
    this.buildings.push(b);

    // Remove any trees in the construction footprint
    this.decorations = this.decorations.filter(d => {
      const dx = Math.floor(d.x);
      const dy = Math.floor(d.y);
      return !(dx >= tx && dx < tx + b.def.width && dy >= ty && dy < ty + b.def.height);
    });

    if (defId === 'cyclopean_slab') {
      this.gridGraph.setFoundation(tx, ty, b.def.width, b.def.height, true);
    } else {
      this.gridGraph.setBuildingOccupied(tx, ty, b.def.width, b.def.height, true);
    }

    if (isInstant && owner === 'player' && this.objectiveManager) {
      this.objectiveManager.recordBuildingErected(defId);
    }

    // Contextual Advisor warning / confirmation on placement
    if (!isInstant && owner === 'player') {
      if (bDef.requiresFoundation && !hasFoundation) {
        EventBus.get().emit('advisor:message', {
          speaker: 'tarkhunta',
          text: `Wanax! You erect ${bDef.name} upon bare sand! Without cyclopean slabs, its structure suffers a 50% HP penalty!`,
          isAlert: true
        });
      } else if (bDef.requiresFoundation && hasFoundation) {
        EventBus.get().emit('advisor:message', {
          speaker: 'tarkhunta',
          text: `Megalithic foundation secured. The stonecutters anchor ${bDef.name} with bronze clamps (100% HP)!`,
          isAlert: false
        });
      }
    }

    EventBus.get().emit('audio:build');
    return b;
  }

  private spawnUnit(defId: string, owner: any, wx: number, wy: number): UnitEntity {
    const u = new UnitEntity(this.nextEntityId++, defId, owner, wx, wy);
    this.units.push(u);
    return u;
  }

  private isSpawnTileClearOfBuildingsAndObstacles(tx: number, ty: number): boolean {
    if (tx < 6 || !this.gridGraph.isInBounds(tx, ty)) return false;
    if (this.gridGraph.isBuildingOccupied(tx, ty)) return false;
    if (!this.gridGraph.isWalkable(tx, ty)) return false;

    // Defensive check against live buildings array (excluding walkable cyclopean_slab)
    for (const other of this.buildings) {
      if (other.hp <= 0 || other.defId === 'cyclopean_slab') continue;
      if (
        tx >= other.tx &&
        tx < other.tx + other.def.width &&
        ty >= other.ty &&
        ty < other.ty + other.def.height
      ) {
        return false;
      }
    }
    return true;
  }

  private isTileOccupiedByUnit(tx: number, ty: number): boolean {
    return this.units.some(
      un => un.hp > 0 && Math.floor(un.x / TILE_SIZE) === tx && Math.floor(un.y / TILE_SIZE) === ty
    );
  }

  private getBuildingCardinalPerimeter(b: BuildingEntity): GridCoord[] {
    const tiles: GridCoord[] = [];
    const w = b.def.width;
    const h = b.def.height;
    const centerDx = Math.floor(w / 2);

    const pushHorizontalEdge = (y: number) => {
      const seen = new Set<number>();
      for (let offset = 0; offset < w; offset++) {
        for (const sign of offset === 0 ? [0] : [-1, 1]) {
          const dx = centerDx + sign * offset;
          if (dx >= 0 && dx < w && !seen.has(dx)) {
            seen.add(dx);
            tiles.push({ tx: b.tx + dx, ty: y });
          }
        }
      }
    };

    // 1. South edge (preferred spawn front, center outward)
    pushHorizontalEdge(b.ty + h);

    // 2. East edge (bottom to top)
    for (let dy = h - 1; dy >= 0; dy--) {
      tiles.push({ tx: b.tx + w, ty: b.ty + dy });
    }

    // 3. West edge (bottom to top)
    for (let dy = h - 1; dy >= 0; dy--) {
      tiles.push({ tx: b.tx - 1, ty: b.ty + dy });
    }

    // 4. North edge (center outward)
    pushHorizontalEdge(b.ty - 1);

    return tiles;
  }

  private findSpawnTileForBuilding(b: BuildingEntity): GridCoord | null {
    const perimeter = this.getBuildingCardinalPerimeter(b);
    const openExits: GridCoord[] = [];

    for (const tile of perimeter) {
      if (this.isSpawnTileClearOfBuildingsAndObstacles(tile.tx, tile.ty)) {
        if (!this.isTileOccupiedByUnit(tile.tx, tile.ty)) {
          return tile;
        }
        openExits.push(tile);
      }
    }

    // All cardinal sides around the building are blocked by buildings/obstacles
    if (openExits.length === 0) {
      return null;
    }

    // All immediate exits have units standing on them:
    // BFS outward through walkable tiles only (never jumping over walls/buildings)
    const maxDepth = 4;
    const visited = new Set<number>();
    const queue: Array<{ tx: number; ty: number; depth: number }> = [];

    for (const exit of openExits) {
      const key = exit.ty * this.gridGraph.width + exit.tx;
      if (!visited.has(key)) {
        visited.add(key);
        queue.push({ tx: exit.tx, ty: exit.ty, depth: 0 });
      }
    }

    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      if (cur.depth >= maxDepth) continue;

      const neighbors = this.gridGraph.getNeighbors(cur.tx, cur.ty, true);
      for (const n of neighbors) {
        const key = n.ty * this.gridGraph.width + n.tx;
        if (visited.has(key)) continue;
        visited.add(key);

        if (!this.isSpawnTileClearOfBuildingsAndObstacles(n.tx, n.ty)) continue;

        if (!this.isTileOccupiedByUnit(n.tx, n.ty)) {
          return { tx: n.tx, ty: n.ty };
        }

        queue.push({ tx: n.tx, ty: n.ty, depth: cur.depth + 1 });
      }
    }

    return null;
  }

  private trainUnit(unitDefId: string): void {
    const def = UNITS[unitDefId];
    if (!def) return;

    // Locate the training structure
    let trainer: BuildingEntity | undefined;
    if (
      this.selectedBuilding &&
      this.selectedBuilding.owner === 'player' &&
      this.selectedBuilding.buildProgress >= 1.0 &&
      this.selectedBuilding.def.producesUnits?.includes(unitDefId)
    ) {
      trainer = this.selectedBuilding;
    } else {
      const candidates = this.buildings.filter(
        b => b.owner === 'player' && b.buildProgress >= 1.0 && b.def.producesUnits?.includes(unitDefId)
      );
      trainer = candidates.find(b => !b.isSpawnBlocked && this.findSpawnTileForBuilding(b) !== null) || candidates[0];
    }

    if (!trainer) {
      EventBus.get().emit('advisor:message', {
        speaker: 'burna_khabir',
        text: `Construct and select a completed military structure to train ${def.name}.`,
        isAlert: true
      });
      return;
    }

    const hasFreeSpawn = this.findSpawnTileForBuilding(trainer) !== null;
    trainer.isSpawnBlocked = !hasFreeSpawn;
    if (!hasFreeSpawn) {
      EventBus.get().emit('advisor:message', {
        speaker: 'tarkhunta',
        text: `${trainer.def.name} is completely surrounded! Clear space around the structure before training more units.`,
        isAlert: true
      });
      EventBus.get().emit('fx:floating_text', {
        text: 'EXIT BLOCKED!',
        color: '#f87171',
        x: trainer.centerX,
        y: trainer.centerY - 24
      });
      if (this.selectedBuilding === trainer) {
        this.refreshHUDSelection();
      }
      return;
    }

    if (trainer.trainingQueue.length >= 5) {
      EventBus.get().emit('advisor:message', {
        speaker: 'tarkhunta',
        text: `Training ground full! Maximum 5 recruits in queue.`,
        isAlert: true
      });
      return;
    }

    if (!this.economy.canAfford(def.cost)) {
      const r = this.economy.resources;
      const missing: string[] = [];
      if (def.cost.copper && r.copper < def.cost.copper) missing.push(`${Math.ceil(def.cost.copper - r.copper)} Copper [Cop]`);
      if (def.cost.tin && r.tin < def.cost.tin) missing.push(`${Math.ceil(def.cost.tin - r.tin)} Tin [Tin]`);
      if (def.cost.stone && r.stone < def.cost.stone) missing.push(`${Math.ceil(def.cost.stone - r.stone)} Stone [Stn]`);
      if (def.cost.timber && r.timber < def.cost.timber) missing.push(`${Math.ceil(def.cost.timber - r.timber)} Timber [Tmb]`);
      if (def.cost.iron && r.iron < def.cost.iron) missing.push(`${Math.ceil(def.cost.iron - r.iron)} Iron [Irn]`);
      if (def.cost.grain && r.grain < def.cost.grain) missing.push(`${Math.ceil(def.cost.grain - r.grain)} Grain [Grn]`);
      EventBus.get().emit('advisor:message', {
        speaker: 'burna_khabir',
        text: `Tarkhunta denies us! Lacking: ${missing.join(', ')} to train ${def.name}.`,
        isAlert: true
      });
      return;
    }

    // Includi nel conteggio supply anche le unità già in coda di addestramento
    let queuedSupply = 0;
    for (const b of this.buildings) {
      if (b.owner === 'player') {
        for (const item of b.trainingQueue) {
          queuedSupply += UNITS[item.unitDefId]?.supplyCost || 0;
        }
      }
    }

    if (!this.economy.hasAvailableSupply(def.supplyCost + queuedSupply)) {
      EventBus.get().emit('advisor:message', {
        speaker: 'burna_khabir',
        text: 'Maximum supply capacity reached! Construct additional granaries.',
        isAlert: true
      });
      return;
    }

    this.economy.spend(def.cost);
    const trainSeconds = def.trainTime || 5.0;
    trainer.trainingQueue.push({
      unitDefId,
      totalTime: trainSeconds,
      remainingTime: trainSeconds
    });

    EventBus.get().emit('audio:click');
    EventBus.get().emit('fx:floating_text', {
      text: `TRAINING ${def.name.split(' ')[0].toUpperCase()} (${trainSeconds}s)`,
      color: '#38bdf8',
      x: trainer.centerX,
      y: trainer.centerY - 24
    });

    if (this.selectedBuilding === trainer) {
      this.refreshHUDSelection();
    }
  }

  private getUnitCommandMode(units: UnitEntity[]): 'move' | 'stop' | 'attack' | 'harvest' {
    const playerUnits = units.filter(u => u.owner === 'player' && u.hp > 0);
    if (playerUnits.length === 0) return 'move';

    // 1. If any selected unit is actively attacking or targeting an enemy
    if (playerUnits.some(u => u.state === 'ATTACK_TARGET' || u.targetEntityId !== null)) {
      return 'attack';
    }
    // 2. If any selected unit is gathering or hauling resources
    if (playerUnits.some(u => u.state === 'HARVESTING' || u.state === 'HARVEST_SEEK' || u.state === 'RETURN_CARGO' || u.state === 'WAITING_STORAGE')) {
      return 'harvest';
    }
    // 3. If all selected units were explicitly halted
    if (playerUnits.every(u => u.isHalted && u.state === 'IDLE')) {
      return 'stop';
    }
    return 'move';
  }

  private refreshHUDSelection(): void {
    if (!this.hud) return;
    if (
      this.selectedBuilding &&
      this.selectedBuilding.buildProgress >= 1.0 &&
      this.selectedBuilding.def.producesUnits &&
      this.selectedBuilding.def.producesUnits.length > 0 &&
      this.gridGraph
    ) {
      this.selectedBuilding.isSpawnBlocked = this.findSpawnTileForBuilding(this.selectedBuilding) === null;
    }
    this.hud.updateSelection(
      this.selectedUnits,
      this.selectedBuilding,
      this.selectedVein,
      this.activeUnitCommand,
      this.buildingToPlace
    );
  }

  private closeAllModals(): void {
    if (this.titleScreen) this.titleScreen.hide();
    if (this.councilModal) this.councilModal.hide();
    if (this.campaignMapModal) this.campaignMapModal.hide();
    if (this.chronicleModal) this.chronicleModal.hide();
    if (this.settingsModal) this.settingsModal.hide();
    if (this.narrativeInterludeModal) this.narrativeInterludeModal.hide();
    if (this.prologueModal) this.prologueModal.hide();
    if (this.epilogueModal) this.epilogueModal.hide();
  }

  private setupInputHandlers(): void {
    window.addEventListener('keydown', (e) => {
      if (
        e.code === 'ArrowUp' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight' ||
        e.code === 'Space'
      ) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault();
        }
      }
      this.keysDown.add(e.code);
      if (e.code === 'Escape') {
        if (this.objectiveManager?.isGameOver) {
          return;
        }
        // If an overlay modal is open, Escape closes it and resumes
        this.closeAllModals();
        this.isGamePaused = !this.isGamePaused;
        if (this.isGamePaused) {
          this.settingsModal.show(true);
        } else {
          this.settingsModal.hide();
        }
      } else if (e.code === 'KeyM') {
        const muted = this.audio.toggleMute();
        console.log('Audio muted:', muted);
      } else if (e.code === 'Equal' || e.code === 'NumpadAdd') {
        this.camera.setZoom(this.camera.zoom + 0.05);
      } else if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
        this.camera.setZoom(this.camera.zoom - 0.05);
      } else if (e.code === 'Digit0' || e.code === 'Numpad0') {
        this.camera.setZoom(0.85);
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keysDown.delete(e.code);
    });

    // Smooth mouse wheel zoom anchored to cursor
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const step = e.deltaY < 0 ? 0.05 : -0.05;
      this.camera.setZoom(this.camera.zoom + step, sx, sy);
    }, { passive: false });

    this.canvas.addEventListener('mousedown', (e) => {
      // Ensure iframe receives keyboard focus on click (important for itch.io embeds)
      window.focus();
      // Begin BGM on first interaction
      this.audio.startBGM();
      this.isCommandManuallyArmed = false;

      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const worldPos = this.camera.screenToWorld(sx, sy);

      if (e.button === 0) {
        // Left click: place structure or start box selection
        if (this.buildingToPlace) {
          // Place building structure
          const bDef = BUILDINGS[this.buildingToPlace];
          const tx = Math.floor(worldPos.x / TILE_SIZE);
          const ty = Math.floor(worldPos.y / TILE_SIZE);

          if (!this.canPlaceBuilding(this.buildingToPlace, tx, ty)) {
            EventBus.get().emit('advisor:message', {
              speaker: 'burna_khabir',
              text: 'Terrain unsuitable or blocked! Cannot erect structure here.',
              isAlert: true
            });
            EventBus.get().emit('audio:combat_hit');
            return;
          }

          if (this.economy.canAfford(bDef.cost)) {
            this.economy.spend(bDef.cost);
            this.spawnBuilding(this.buildingToPlace, 'player', tx, ty, false);
            this.buildingToPlace = null;
            this.refreshHUDSelection();
          } else {
            const missing: string[] = [];
            const r = this.economy.resources;
            if (bDef.cost.copper && r.copper < bDef.cost.copper) missing.push(`${Math.ceil(bDef.cost.copper - r.copper)} Copper [Cop]`);
            if (bDef.cost.tin && r.tin < bDef.cost.tin) missing.push(`${Math.ceil(bDef.cost.tin - r.tin)} Tin [Tin]`);
            if (bDef.cost.stone && r.stone < bDef.cost.stone) missing.push(`${Math.ceil(bDef.cost.stone - r.stone)} Stone [Stn]`);
            if (bDef.cost.timber && r.timber < bDef.cost.timber) missing.push(`${Math.ceil(bDef.cost.timber - r.timber)} Timber [Tmb]`);
            if (bDef.cost.iron && r.iron < bDef.cost.iron) missing.push(`${Math.ceil(bDef.cost.iron - r.iron)} Iron [Irn]`);
            if (bDef.cost.grain && r.grain < bDef.cost.grain) missing.push(`${Math.ceil(bDef.cost.grain - r.grain)} Grain [Grn]`);

            EventBus.get().emit('advisor:message', {
              speaker: 'burna_khabir',
              text: `Insufficient resources for ${bDef.name}! Missing: ${missing.join(', ')}.`,
              isAlert: true
            });
            EventBus.get().emit('audio:combat_hit');
          }
          return;
        }

        this.isDraggingBox = true;
        this.dragStart = { x: sx, y: sy };
        this.dragCurrent = { x: sx, y: sy };
      } else if (e.button === 2) {
        // Right click: cancel building placement or issue contextual command
        e.preventDefault();
        if (this.buildingToPlace) {
          this.buildingToPlace = null;
          EventBus.get().emit('audio:click');
          this.refreshHUDSelection();
          return;
        }
        this.issueContextCommand(worldPos.x, worldPos.y);
      }
    });

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.dragCurrent = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top
      };

      // Hover feedback: if friendly combat units are selected and hovering over an enemy, show crosshair
      if (this.selectedUnits.some(u => u.owner === 'player' && u.hp > 0)) {
        const hoverPos = this.camera.screenToWorld(this.dragCurrent.x, this.dragCurrent.y);
        const hoverTx = Math.floor(hoverPos.x / TILE_SIZE);
        const hoverTy = Math.floor(hoverPos.y / TILE_SIZE);
        const hoverEnemy = this.units.find(
          u => u.owner !== 'player' && u.hp > 0 &&
          (Math.hypot(u.x - hoverPos.x, u.y - hoverPos.y) < 28 ||
           (Math.floor(u.x / TILE_SIZE) === hoverTx && Math.floor(u.y / TILE_SIZE) === hoverTy))
        );
        this.canvas.style.cursor = hoverEnemy ? 'crosshair' : 'default';
      } else {
        this.canvas.style.cursor = 'default';
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0 && this.isDraggingBox) {
        this.isDraggingBox = false;
        this.resolveBoxSelection();
      }
    });
  }

  private resolveBoxSelection(): void {
    const p1 = this.camera.screenToWorld(
      Math.min(this.dragStart.x, this.dragCurrent.x),
      Math.min(this.dragStart.y, this.dragCurrent.y)
    );
    const p2 = this.camera.screenToWorld(
      Math.max(this.dragStart.x, this.dragCurrent.x),
      Math.max(this.dragStart.y, this.dragCurrent.y)
    );

    const isClick = Math.abs(this.dragStart.x - this.dragCurrent.x) < 6 && Math.abs(this.dragStart.y - this.dragCurrent.y) < 6;

    if (isClick) {
      const friendlyTroops = this.selectedUnits.filter(u => u.owner === 'player' && u.hp > 0);
      const clickTx = Math.floor(p1.x / TILE_SIZE);
      const clickTy = Math.floor(p1.y / TILE_SIZE);

      // Check if clicking an enemy unit
      const clickedEnemy = this.units.find(
        u => u.owner !== 'player' && u.hp > 0 &&
        (Math.hypot(u.x - p1.x, u.y - p1.y) < 42 ||
         (Math.abs(u.x - p1.x) <= 28 && Math.abs(u.y - p1.y) <= 38) ||
         (Math.floor(u.x / TILE_SIZE) === clickTx && Math.floor(u.y / TILE_SIZE) === clickTy))
      );

      if (clickedEnemy) {
        if (friendlyTroops.length > 0) {
          for (const u of friendlyTroops) {
            u.targetMineCoord = null;
            u.targetEntityId = clickedEnemy.id;
            u.state = 'ATTACK_TARGET';
            u.path = [];
            u.isHalted = false;
            u.isAttackMove = false;
          }

          this.activeUnitCommand = 'attack';
          EventBus.get().emit('audio:command');
          EventBus.get().emit('fx:floating_text', {
            text: 'ATTACK ENEMY!',
            color: '#ef4444',
            x: clickedEnemy.x,
            y: clickedEnemy.y - 28
          });
          EventBus.get().emit('fx:combat_hit', {
            x: clickedEnemy.x,
            y: clickedEnemy.y,
            color: '#ef4444'
          });
          this.refreshHUDSelection();
          return;
        } else {
          // Select enemy to inspect stats
          for (const u of this.units) u.isSelected = false;
          for (const b of this.buildings) b.isSelected = false;
          this.selectedUnits = [clickedEnemy];
          this.selectedBuilding = null;
          this.selectedVein = null;
          this.activeUnitCommand = 'move';
          this.refreshHUDSelection();
          return;
        }
      }

      // Check if clicking a friendly unit
      const clickedFriendly = this.units.find(
        u => u.owner === 'player' && u.hp > 0 && Math.hypot(u.x - p1.x, u.y - p1.y) < 24
      );
      if (clickedFriendly) {
        for (const u of this.units) u.isSelected = false;
        for (const b of this.buildings) b.isSelected = false;
        clickedFriendly.isSelected = true;
        this.selectedUnits = [clickedFriendly];
        this.selectedBuilding = null;
        this.selectedVein = null;
        this.activeUnitCommand = this.getUnitCommandMode(this.selectedUnits);
        EventBus.get().emit('audio:select');
        this.refreshHUDSelection();
        return;
      }

      // Check if clicking a building
      const tx = Math.floor(p1.x / TILE_SIZE);
      const ty = Math.floor(p1.y / TILE_SIZE);
      const clickedRealB = this.buildings.find(
        b => b.defId !== 'cyclopean_slab' &&
             tx >= b.tx && tx < b.tx + b.def.width &&
             ty >= b.ty - 0.7 && ty < b.ty + b.def.height
      );
      const clickedB = clickedRealB || this.buildings.find(
        b => tx >= b.tx && tx < b.tx + b.def.width && ty >= b.ty && ty < b.ty + b.def.height
      );
      if (clickedB) {
        for (const u of this.units) u.isSelected = false;
        for (const b of this.buildings) b.isSelected = false;
        clickedB.isSelected = true;
        this.selectedUnits = [];
        this.selectedBuilding = clickedB;
        this.selectedVein = null;
        this.activeUnitCommand = 'move';
        EventBus.get().emit('audio:select');
        this.refreshHUDSelection();
        return;
      }

      // Check if clicking a resource vein or tree
      const tileType = this.tileRenderer.getTile(tx, ty);
      let foundVein: { name: string; type: string; current: number; max: number; tx: number; ty: number } | null = null;
      if (tileType.startsWith('vein_')) {
        const res = this.tileRenderer.getVeinReserve(tx, ty);
        if (res) {
          const oreName = res.type === 'copper' ? 'Malachite / Copper Deposit' :
                          (res.type === 'tin' ? 'Cassiterite / Tin Deposit' :
                          (res.type === 'stone' ? 'Limestone / Stone Quarry' : 'Hematite / Iron Deposit'));
          foundVein = { name: oreName, type: res.type, current: res.current, max: res.max, tx, ty };
        }
      } else {
        const clickedTree = this.decorations.find(
          d => Math.hypot(d.x - (tx + 0.5), d.y - (ty + 0.5)) < 1.0
        );
        if (clickedTree) {
          foundVein = {
            name: clickedTree.type === 'cedar' ? 'Mediterranean Cedar Tree' : 'Felled Cedar Stump',
            type: 'timber',
            current: clickedTree.current,
            max: clickedTree.max,
            tx,
            ty
          };
        }
      }

      if (foundVein) {
        const workers = friendlyTroops.filter(u => u.def.category === 'worker' || !!u.def.cargoCapacity);
        if (workers.length > 0 && this.activeUnitCommand === 'harvest') {
          for (const w of workers) {
            w.targetMineCoord = { tx: foundVein.tx, ty: foundVein.ty };
            w.state = 'HARVESTING';
            w.path = [];
          }
          EventBus.get().emit('audio:command');
          EventBus.get().emit('fx:floating_text', {
            text: 'HARVESTING STARTED',
            color: '#38bdf8',
            x: workers[0].x,
            y: workers[0].y - 20
          });
          return;
        } else {
          for (const u of this.units) u.isSelected = false;
          for (const b of this.buildings) b.isSelected = false;
          this.selectedUnits = [];
          this.selectedBuilding = null;
          this.selectedVein = foundVein;
          this.activeUnitCommand = 'move';
          EventBus.get().emit('audio:select');
          this.refreshHUDSelection();
          return;
        }
      }

      // Empty ground clicked
      if (friendlyTroops.length > 0) {
        if (this.activeUnitCommand === 'move') {
          for (const u of friendlyTroops) {
            u.isHalted = false;
            u.isAttackMove = false;
          }
          this.issueContextCommand(p1.x, p1.y);
          return;
        } else if (this.activeUnitCommand === 'attack') {
          for (const u of friendlyTroops) {
            u.isHalted = false;
            u.isAttackMove = true;
          }
          this.issueContextCommand(p1.x, p1.y);
          return;
        } else if (this.activeUnitCommand === 'harvest') {
          EventBus.get().emit('fx:floating_text', {
            text: 'SELECT AN ORE DEPOSIT OR TREE!',
            color: '#fbbf24',
            x: p1.x,
            y: p1.y - 12
          });
          return;
        }
      }

      // Click on empty space with no friendly troops -> deselect
      for (const u of this.units) u.isSelected = false;
      for (const b of this.buildings) b.isSelected = false;
      this.selectedUnits = [];
      this.selectedBuilding = null;
      this.selectedVein = null;
      this.refreshHUDSelection();
      return;
    }

    // Box drag selection
    for (const u of this.units) u.isSelected = false;
    for (const b of this.buildings) b.isSelected = false;
    this.selectedUnits = [];
    this.selectedBuilding = null;
    this.selectedVein = null;

    for (const u of this.units) {
      if (u.owner === 'player' && u.hp > 0 && u.x >= p1.x && u.x <= p2.x && u.y >= p1.y && u.y <= p2.y) {
        u.isSelected = true;
        this.selectedUnits.push(u);
      }
    }
    if (this.selectedUnits.length > 0) {
      this.activeUnitCommand = this.getUnitCommandMode(this.selectedUnits);
      EventBus.get().emit('audio:select');
    }

    this.refreshHUDSelection();
  }

  private issueContextCommand(wx: number, wy: number): void {
    if (this.selectedUnits.length === 0) return;

    EventBus.get().emit('audio:command');

    const clickTx = Math.floor(wx / TILE_SIZE);
    const clickTy = Math.floor(wy / TILE_SIZE);

    // Check if clicking on an enemy unit (with generous bounding radius and box)
    const targetEnemyUnit = this.units.find(
      u => u.owner !== 'player' && u.hp > 0 &&
      (Math.hypot(u.x - wx, u.y - wy) < 42 ||
       (Math.abs(u.x - wx) <= 28 && Math.abs(u.y - wy) <= 38) ||
       (Math.floor(u.x / TILE_SIZE) === clickTx && Math.floor(u.y / TILE_SIZE) === clickTy))
    );

    // Check if clicking on an enemy building (exclude indestructible natural landmarks like lion_den)
    const targetEnemyBuilding = this.buildings.find(
      b => b.owner !== 'player' && b.owner !== 'neutral' && !b.def.indestructible && b.defId !== 'lion_den' && b.hp > 0 &&
      clickTx >= b.tx && clickTx < b.tx + b.def.width &&
      clickTy >= b.ty && clickTy < b.ty + b.def.height
    );

    // Check if player clicked on an indestructible natural cavern (e.g., lion_den)
    const clickedIndestructible = !targetEnemyUnit && !targetEnemyBuilding && this.buildings.find(
      b => (b.def.indestructible || b.defId === 'lion_den') &&
      clickTx >= b.tx && clickTx < b.tx + b.def.width &&
      clickTy >= b.ty && clickTy < b.ty + b.def.height
    );
    if (clickedIndestructible) {
      EventBus.get().emit('fx:floating_text', {
        text: 'INDESTRUCTIBLE CAVERN — SLAY THE LION!',
        color: '#94a3b8',
        x: clickedIndestructible.centerX,
        y: clickedIndestructible.centerY - 24
      });
    }

    let targetTx = clickTx;
    let targetTy = clickTy;

    // Prevent land units from marching into deep sea only if NOT targeting an enemy entity
    if (!targetEnemyUnit && !targetEnemyBuilding) {
      const isWater = targetTx < 6 || this.tileRenderer.getTile(targetTx, targetTy) === 'water';
      if (isWater) {
        targetTx = 6;
        wx = 6 * TILE_SIZE + 24;
        EventBus.get().emit('fx:floating_text', {
          text: 'CANNOT CROSS WATER!',
          color: '#38bdf8',
          x: wx,
          y: wy - 18
        });
      }
    }

    if (targetEnemyUnit) {
      EventBus.get().emit('fx:floating_text', {
        text: 'ATTACK!',
        color: '#ef4444',
        x: targetEnemyUnit.x,
        y: targetEnemyUnit.y - 28
      });
      EventBus.get().emit('fx:combat_hit', {
        x: targetEnemyUnit.x,
        y: targetEnemyUnit.y,
        color: '#ef4444'
      });
    }

    // Check if clicking on a friendly storehouse / dropoff building (Acropolis, Granary, Foundry, Smelter)
    const targetFriendlyBuilding = this.buildings.find(
      b => b.owner === 'player' &&
           ((targetTx >= b.tx && targetTx < b.tx + b.def.width && targetTy >= b.ty && targetTy < b.ty + b.def.height) ||
            (targetTx >= b.tx && targetTx < b.tx + b.def.width && targetTy >= b.ty - 0.7 && targetTy < b.ty + b.def.height))
    );

    // Check if clicking on a resource node vein or stone quarry
    const tileType = this.tileRenderer.getTile(targetTx, targetTy);
    const isResourceNode = tileType.startsWith('vein_');

    // Check if clicking on a cedar tree for timber
    const targetTree = this.decorations.find(
      d => d.type === 'cedar' && d.current > 0 && Math.hypot(d.x - (targetTx + 0.5), d.y - (targetTy + 0.5)) < 1.2
    );

    // Formation slotting to guarantee no two units are assigned the same tile
    const assignedTiles = new Set<string>();
    const spiralOffsets = [
      { dx: 0, dy: 0 },
      { dx: 1, dy: 0 }, { dx: -1, dy: 0 }, { dx: 0, dy: 1 }, { dx: 0, dy: -1 },
      { dx: 1, dy: 1 }, { dx: -1, dy: 1 }, { dx: 1, dy: -1 }, { dx: -1, dy: -1 },
      { dx: 2, dy: 0 }, { dx: -2, dy: 0 }, { dx: 0, dy: 2 }, { dx: 0, dy: -2 },
      { dx: 2, dy: 1 }, { dx: -2, dy: 1 }, { dx: 1, dy: 2 }, { dx: -1, dy: 2 }
    ];

    for (let i = 0; i < this.selectedUnits.length; i++) {
      const u = this.selectedUnits[i];
      u.isHalted = false;

      if (targetEnemyUnit) {
        u.targetMineCoord = null;
        u.targetEntityId = targetEnemyUnit.id;
        u.state = 'ATTACK_TARGET';
        u.path = [];
      } else if (targetEnemyBuilding) {
        u.targetMineCoord = null;
        u.targetEntityId = targetEnemyBuilding.id;
        u.state = 'ATTACK_TARGET';
        u.path = [];
      } else if (
        targetFriendlyBuilding &&
        u.def.category === 'worker' &&
        (u.currentCargoAmount > 0 || u.state === 'WAITING_STORAGE') &&
        (targetFriendlyBuilding.defId === 'acropolis' || targetFriendlyBuilding.defId === 'granary' || targetFriendlyBuilding.defId === 'bronze_foundry' || targetFriendlyBuilding.defId === 'iron_smelter' || targetFriendlyBuilding.defId === 'primitive_bloomery' || targetFriendlyBuilding.defId === 'peoples_armory' || targetFriendlyBuilding.defId === 'iron_bastion')
      ) {
        // Player directed donkey caravan to unload at a Granary, Megaron, or Foundry!
        const harvestTarget = u.targetMineCoord || u.lastHarvestCoord;
        u.targetMineCoord = harvestTarget ? { ...harvestTarget } : null;
        u.lastHarvestCoord = harvestTarget ? { ...harvestTarget } : null;
        u.targetDropoffBuildingId = targetFriendlyBuilding.id;
        u.isManualDropoffOrder = true;

        // Find nearest walkable entrance/perimeter tile outside the solid walls of the building
        let dropTx = targetFriendlyBuilding.tx + Math.floor(targetFriendlyBuilding.def.width / 2);
        let dropTy = targetFriendlyBuilding.ty + targetFriendlyBuilding.def.height;
        if (!this.gridGraph.isInBounds(dropTx, dropTy) || !this.gridGraph.isWalkable(dropTx, dropTy) || dropTx < 6) {
          let bestD = Infinity;
          for (let dy = -1; dy <= targetFriendlyBuilding.def.height; dy++) {
            for (let dx = -1; dx <= targetFriendlyBuilding.def.width; dx++) {
              if (dx >= 0 && dx < targetFriendlyBuilding.def.width && dy >= 0 && dy < targetFriendlyBuilding.def.height) continue;
              const px = targetFriendlyBuilding.tx + dx;
              const py = targetFriendlyBuilding.ty + dy;
              if (px >= 6 && this.gridGraph.isInBounds(px, py) && this.gridGraph.isWalkable(px, py)) {
                const curTx = Math.floor(u.x / TILE_SIZE);
                const curTy = Math.floor(u.y / TILE_SIZE);
                const d = Math.hypot(px - curTx, py - curTy);
                if (d < bestD) {
                  bestD = d;
                  dropTx = px;
                  dropTy = py;
                }
              }
            }
          }
        }

        const startTx = Math.floor(u.x / TILE_SIZE);
        const startTy = Math.floor(u.y / TILE_SIZE);
        const pathCoords = AStar.findPath(this.gridGraph, { tx: startTx, ty: startTy }, { tx: dropTx, ty: dropTy });
        if (pathCoords.length > 0) {
          const finalCoords = (pathCoords.length > 1 && pathCoords[0].tx === startTx && pathCoords[0].ty === startTy)
            ? pathCoords.slice(1)
            : pathCoords;
          u.path = finalCoords.map(c => ({
            x: Math.max(6 * TILE_SIZE + 24, c.tx * TILE_SIZE + 24),
            y: c.ty * TILE_SIZE + 24
          }));
          u.state = 'RETURN_CARGO';
        } else {
          u.path = [];
          u.state = 'IDLE';
        }

        EventBus.get().emit('fx:floating_text', {
          text: `DELIVERING TO ${targetFriendlyBuilding.def.name.split(' ')[0].toUpperCase()}!`,
          color: '#60a5fa',
          x: u.x,
          y: u.y - 20
        });
        EventBus.get().emit('advisor:message', {
          speaker: 'burna_khabir',
          text: `Caravan resuming! Dispatched to unload at ${targetFriendlyBuilding.def.name}.`,
          isAlert: false
        });
      } else if (isResourceNode && u.def.category === 'worker') {
        // Caravan dispatched to harvest ore or quarry stone
        u.targetMineCoord = { tx: targetTx, ty: targetTy };
        u.lastHarvestCoord = { tx: targetTx, ty: targetTy };
        u.targetPosition = { x: targetTx * TILE_SIZE + 24, y: targetTy * TILE_SIZE + 24 };
        u.currentCargoType = tileType.replace('vein_', '');
        u.lastCargoType = u.currentCargoType;

        const startTx = Math.floor(u.x / TILE_SIZE);
        const startTy = Math.floor(u.y / TILE_SIZE);
        const pathCoords = AStar.findPath(this.gridGraph, { tx: startTx, ty: startTy }, { tx: targetTx, ty: targetTy });
        if (pathCoords.length > 0) {
          const finalCoords = (pathCoords.length > 1 && pathCoords[0].tx === startTx && pathCoords[0].ty === startTy)
            ? pathCoords.slice(1)
            : pathCoords;
          u.path = finalCoords.map(c => ({
            x: Math.max(6 * TILE_SIZE + 24, c.tx * TILE_SIZE + 24),
            y: c.ty * TILE_SIZE + 24
          }));
          u.state = 'HARVEST_SEEK';
        } else {
          u.path = [];
          u.state = 'IDLE';
        }
      } else if (targetTree && u.def.category === 'worker') {
        // Caravan dispatched to fell and harvest cedar timber
        const treeTx = Math.floor(targetTree.x);
        const treeTy = Math.floor(targetTree.y);
        u.targetMineCoord = { tx: treeTx, ty: treeTy };
        u.lastHarvestCoord = { tx: treeTx, ty: treeTy };
        u.targetPosition = { x: targetTree.x * TILE_SIZE, y: targetTree.y * TILE_SIZE };
        u.currentCargoType = 'timber';
        u.lastCargoType = 'timber';

        const startTx = Math.floor(u.x / TILE_SIZE);
        const startTy = Math.floor(u.y / TILE_SIZE);
        const pathCoords = AStar.findPath(this.gridGraph, { tx: startTx, ty: startTy }, { tx: treeTx, ty: treeTy });
        if (pathCoords.length > 0) {
          const finalCoords = (pathCoords.length > 1 && pathCoords[0].tx === startTx && pathCoords[0].ty === startTy)
            ? pathCoords.slice(1)
            : pathCoords;
          u.path = finalCoords.map(c => ({
            x: Math.max(6 * TILE_SIZE + 24, c.tx * TILE_SIZE + 24),
            y: c.ty * TILE_SIZE + 24
          }));
          u.state = 'HARVEST_SEEK';
        } else {
          u.path = [];
          u.state = 'IDLE';
        }
      } else {
        // Normal unit movement order: assign distinct destination tile for this unit
        u.targetMineCoord = null;
        u.targetEntityId = null;

        let unitTargetTx = targetTx;
        let unitTargetTy = targetTy;

        // Find a distinct walkable tile around the target point that no other selected unit has taken
        // and that is not already occupied by another stationary unit
        for (const off of spiralOffsets) {
          const cTx = targetTx + off.dx;
          const cTy = targetTy + off.dy;
          const key = `${cTx},${cTy}`;
          if (cTx >= 6 && this.gridGraph.isInBounds(cTx, cTy) && this.gridGraph.isWalkable(cTx, cTy) && !assignedTiles.has(key)) {
            const isOccupiedByOther = this.units.some(
              un => un.id !== u.id && !this.selectedUnits.includes(un) && un.hp > 0 &&
              (Math.floor(un.x / TILE_SIZE) === cTx && Math.floor(un.y / TILE_SIZE) === cTy ||
               Math.hypot(un.x - (cTx * TILE_SIZE + 24), un.y - (cTy * TILE_SIZE + 24)) < 34)
            );
            if (!isOccupiedByOther) {
              unitTargetTx = cTx;
              unitTargetTy = cTy;
              assignedTiles.add(key);
              break;
            }
          }
        }

        // Navigate using A* pathfinding avoiding tiles of stationary units
        const startTx = Math.floor(u.x / TILE_SIZE);
        const startTy = Math.floor(u.y / TILE_SIZE);

        const blockedKeys = new Set<number>();
        for (const other of this.units) {
          if (other.id !== u.id && other.hp > 0 && !this.selectedUnits.includes(other)) {
            const otx = Math.floor(other.x / TILE_SIZE);
            const oty = Math.floor(other.y / TILE_SIZE);
            if (otx !== unitTargetTx || oty !== unitTargetTy) {
              blockedKeys.add(oty * this.gridGraph.width + otx);
            }
          }
        }

        const pathCoords = AStar.findPath(this.gridGraph, { tx: startTx, ty: startTy }, { tx: unitTargetTx, ty: unitTargetTy }, 3000, blockedKeys);

        if (pathCoords.length > 0) {
          const finalCoords = (pathCoords.length > 1 && pathCoords[0].tx === startTx && pathCoords[0].ty === startTy)
            ? pathCoords.slice(1)
            : pathCoords;
          u.path = finalCoords.map(c => ({
            x: Math.max(6 * TILE_SIZE + 24, c.tx * TILE_SIZE + 24),
            y: c.ty * TILE_SIZE + 24
          }));
          u.state = 'MOVE_TO';
        } else {
          // If no path can be found to the destination avoiding stationary units, stop in current tile!
          u.path = [];
          u.state = 'IDLE';
        }
      }
    }

    this.activeUnitCommand = this.getUnitCommandMode(this.selectedUnits);
    this.refreshHUDSelection();
  }

  private update(dt: number): void {
    // Camera viewport panning
    let camDx = 0;
    let camDy = 0;
    if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) camDx -= 1;
    if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) camDx += 1;
    if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) camDy -= 1;
    if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) camDy += 1;

    if (camDx !== 0 || camDy !== 0) {
      const len = Math.hypot(camDx, camDy);
      this.camera.moveBy(
        (camDx / len) * this.camera.panSpeed * dt,
        (camDy / len) * this.camera.panSpeed * dt
      );
    }

    // Update Unit Finite State Machines
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i];
      UnitFSM.updateUnit(
        u,
        dt,
        this.gridGraph,
        this.units,
        this.buildings,
        this.combat,
        this.economy,
        this.tileRenderer,
        this.decorations
      );

      // Remove fallen units and record casualties
      if (u.hp <= 0) {
        if (u.owner === 'sea_peoples') {
          this.objectiveManager.recordEnemyKilled(u.defId);
        } else if (u.owner === 'player') {
          this.objectiveManager.recordFriendlyLost();
        }
        this.units.splice(i, 1);
      }
    }

    // Physical unit-to-unit separation & tile occupancy enforcement
    // Ensures troops, donkeys, and Sea Peoples never occupy the same tile or overlap
    UnitFSM.resolveUnitCollisions(this.units, this.buildings);

    // Sync active unit command state if unit state changed dynamically in combat/movement
    if (this.selectedUnits.length > 0) {
      this.selectedUnits = this.selectedUnits.filter(u => u.hp > 0);
      if (this.selectedUnits.length > 0) {
        if (!this.isCommandManuallyArmed) {
          const liveMode = this.getUnitCommandMode(this.selectedUnits);
          if (liveMode !== this.activeUnitCommand) {
            this.activeUnitCommand = liveMode;
            this.refreshHUDSelection();
          }
        }
      } else {
        this.refreshHUDSelection();
      }
    }

    // Real-time update for inspected ore vein or cedar tree
    if (this.selectedVein) {
      if (this.selectedVein.type === 'timber') {
        const tree = this.decorations.find(
          d => Math.hypot(d.x - (this.selectedVein!.tx + 0.5), d.y - (this.selectedVein!.ty + 0.5)) < 1.0
        );
        if (tree && tree.current > 0) {
          this.selectedVein.current = tree.current;
          this.refreshHUDSelection();
        } else {
          this.selectedVein = null;
          this.refreshHUDSelection();
        }
      } else {
        const res = this.tileRenderer.getVeinReserve(this.selectedVein.tx, this.selectedVein.ty);
        if (res && res.current > 0) {
          this.selectedVein.current = res.current;
          this.refreshHUDSelection();
        } else {
          this.selectedVein = null;
          this.refreshHUDSelection();
        }
      }
    }

    // Update buildings (construction progression & destruction)
    for (let i = this.buildings.length - 1; i >= 0; i--) {
      const b = this.buildings[i];
      if (!b.def.indestructible && b.defId !== 'lion_den' && b.hp <= 0) {
        if (b.owner === 'sea_peoples' && (b.defId === 'sea_camp' || b.defId === 'barracks')) {
          if (this.currentScenario?.id === 'scenario_05_silence_great_kings') {
            this.economy.resources.tin = (this.economy.resources.tin || 0) + 80;
            this.economy.resources.copper = (this.economy.resources.copper || 0) + 150;
            EventBus.get().emit('economy:changed', this.economy.resources);
            EventBus.get().emit('fx:floating_text', {
              text: '+80 TIN, +150 COPPER (PLUNDERED MERCHANT CACHE RECOVERED)!',
              color: '#38bdf8',
              x: b.centerX,
              y: b.centerY - 30
            });
            EventBus.get().emit('advisor:message', {
              speaker: 'zalpa',
              text: 'We have stormed the raider camp and reclaimed 80 ingots of rare tin plundered from Ugarit merchant warehouses!',
              isAlert: false
            });
          }
        }

        if (b.defId !== 'cyclopean_slab') {
          this.gridGraph.setBuildingOccupied(b.tx, b.ty, b.def.width, b.def.height, false);
        } else {
          this.gridGraph.setFoundation(b.tx, b.ty, b.def.width, b.def.height, false);
        }
        this.buildings.splice(i, 1);
        continue;
      }

      // Progress active construction sites
      if (b.buildProgress < 1.0) {
        const finished = b.updateConstruction(dt);
        if (finished) {
          EventBus.get().emit('audio:build');
          EventBus.get().emit('fx:floating_text', {
            text: `${b.def.name.toUpperCase()} COMPLETE`,
            color: '#4ade80',
            x: b.centerX,
            y: b.centerY - 24
          });

          if (b.owner === 'player' && this.objectiveManager) {
            this.objectiveManager.recordBuildingErected(b.defId);
          }

          if (b.owner === 'player' && b.defId === 'watchtower' && !this.hasWarnedWatchtower) {
            this.hasWarnedWatchtower = true;
            if (b.hasFoundation) {
              EventBus.get().emit('advisor:message', {
                speaker: 'zalpa',
                text: 'The Watchtower is manned upon cyclopean megaliths! We command sight of the western dunes!',
                isAlert: false
              });
            } else {
              EventBus.get().emit('advisor:message', {
                speaker: 'tarkhunta',
                text: 'The Watchtower is finished, but stands on shifting sand! Without megalithic slabs, its defenses are fragile (-50% HP).',
                isAlert: true
              });
            }
          }

          if (b === this.selectedBuilding) {
            this.refreshHUDSelection();
          }
        } else if (b === this.selectedBuilding) {
          this.refreshHUDSelection();
        }
      } else if (b.def.producesUnits && b.def.producesUnits.length > 0) {
        const wasBlocked = b.isSpawnBlocked;
        const spawnTile = this.findSpawnTileForBuilding(b);
        b.isSpawnBlocked = spawnTile === null;

        if (!b.isSpawnBlocked) {
          b.hasWarnedSpawnBlocked = false;
        }

        if (b.trainingQueue.length > 0) {
          // Progress active unit training queue in completed military structures
          const prevItem = b.trainingQueue[0];
          const prevPct = Math.max(0, Math.min(100, Math.floor((1 - prevItem.remainingTime / prevItem.totalTime) * 100)));
          const trainedId = b.updateTraining(dt, spawnTile !== null);

          if (trainedId && spawnTile) {
            const uDef = UNITS[trainedId];
            this.spawnUnit(trainedId, b.owner, spawnTile.tx * TILE_SIZE + 24, spawnTile.ty * TILE_SIZE + 24);
            if (b.owner === 'player' && this.objectiveManager) {
              this.objectiveManager.recordUnitTrained(trainedId);
            }
            EventBus.get().emit('audio:command');
            EventBus.get().emit('fx:floating_text', {
              text: `${uDef?.name.split(' ')[0].toUpperCase() || 'UNIT'} READY`,
              color: '#4ade80',
              x: spawnTile.tx * TILE_SIZE + 24,
              y: spawnTile.ty * TILE_SIZE - 12
            });
            if (b === this.selectedBuilding) {
              this.refreshHUDSelection();
            }
          } else {
            const current = b.trainingQueue[0];
            const curPct = current
              ? Math.max(0, Math.min(100, Math.floor((1 - current.remainingTime / current.totalTime) * 100)))
              : 0;
            if (b.isSpawnBlocked && current && current.remainingTime <= 0 && !b.hasWarnedSpawnBlocked) {
              b.hasWarnedSpawnBlocked = true;
              if (b.owner === 'player') {
                EventBus.get().emit('advisor:message', {
                  speaker: 'tarkhunta',
                  text: `${b.def.name} exit is completely blocked! Training halted at 100% until surrounding space is cleared.`,
                  isAlert: true
                });
                EventBus.get().emit('fx:floating_text', {
                  text: 'EXIT BLOCKED (100%)',
                  color: '#f87171',
                  x: b.centerX,
                  y: b.centerY - 24
                });
              }
              if (b === this.selectedBuilding) {
                this.refreshHUDSelection();
              }
            } else if (b === this.selectedBuilding && (wasBlocked !== b.isSpawnBlocked || curPct !== prevPct)) {
              this.refreshHUDSelection();
            }
          }
        } else if (wasBlocked !== b.isSpawnBlocked && b === this.selectedBuilding) {
          this.refreshHUDSelection();
        }
      }
    }

    // Calculate supply headroom (only from fully completed structures, plus queued units)
    let totalCap = 10;
    let used = 0;
    for (const b of this.buildings) {
      if (b.owner === 'player' && b.buildProgress >= 1.0 && b.def.supplyProvided) {
        totalCap += b.def.supplyProvided;
      }
      if (b.owner === 'player') {
        for (const item of b.trainingQueue) {
          used += UNITS[item.unitDefId]?.supplyCost || 0;
        }
      }
    }
    for (const u of this.units) {
      if (u.owner === 'player') used += u.def.supplyCost;
    }
    this.economy.updateSupply(totalCap, used);
    this.economy.updateStorageCapacity(this.buildings);

    // Update combat encounters and projectiles
    this.combat.update(dt, this.units, this.buildings);

    // Update Sea Peoples AI Tactical Director with dynamic strategic targeting
    const pStartTx = this.currentScenario?.player?.startPosition?.tx ?? 12;
    const pStartTy = this.currentScenario?.player?.startPosition?.ty ?? 28;
    this.tacticalDirector.update(dt, this.gridGraph, this.units, pStartTx, pStartTy, this.buildings);

    // Update Wildlife Director (Levantine Lion den sorties & hunting AI)
    if (this.wildlifeDirector) {
      this.wildlifeDirector.update(
        dt,
        this.units,
        this.buildings,
        this.gridGraph,
        (defId, owner, x, y) => this.spawnUnit(defId, owner, x, y)
      );
    }

    // Update Campaign Objective Progression & Evaluation
    if (this.objectiveManager) {
      this.objectiveManager.update(
        dt,
        this.buildings,
        this.units,
        this.economy,
        this.tacticalDirector
      );
    }

    // Update combat spark particles
    for (let i = this.combatParticles.length - 1; i >= 0; i--) {
      const p = this.combatParticles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
      if (p.life <= 0) {
        this.combatParticles.splice(i, 1);
      }
    }

    // Update fallen warrior corpse decals
    for (let i = this.fallenWarriors.length - 1; i >= 0; i--) {
      const f = this.fallenWarriors[i];
      f.life -= dt;
      if (f.life <= 0) {
        this.fallenWarriors.splice(i, 1);
      }
    }

    // Update floating text visual FX
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      ft.life -= dt;
      ft.y -= 22 * dt;
      if (ft.life <= 0) {
        this.floatingTexts.splice(i, 1);
      }
    }

    // Contextual narrative check: first tin harvested by caravans
    if (!this.hasHarvestedFirstTin && this.economy.resources.tin > 120) {
      this.hasHarvestedFirstTin = true;
      EventBus.get().emit('advisor:message', {
        speaker: 'tarkhunta',
        text: 'The caravans return with cassiterite! Stoke the foundry flames—true bronze is at hand!',
        isAlert: false
      });
    }

    // Update live HUD countdown timer and status for enemy waves
    this.hud.updateWaveStatus(
      this.tacticalDirector.getNextWaveCountdown(),
      this.tacticalDirector.isFinalAssaultActive(),
      this.tacticalDirector.isAllWavesDefeated()
    );

    // Update Fog of War
    this.updateFogOfWar();
  }

  private updateFogOfWar(): void {
    if (!this.fogRenderer) return;

    // Check if player has an operational Signal Beacon Spire
    const hasActiveSignalBeacon = this.buildings.some(
      b => b.owner === 'player' && b.hp > 0 && b.buildProgress >= 1.0 && b.def.revealsEntireMap
    );
    if (hasActiveSignalBeacon) {
      this.fogRenderer.revealAll(true);
      return;
    }

    this.fogRenderer.resetVisibility();
    for (const u of this.units) {
      if (u.owner === 'player') {
        const tx = Math.floor(u.x / TILE_SIZE);
        const ty = Math.floor(u.y / TILE_SIZE);
        this.fogRenderer.revealRadius(tx, ty, 6);
      }
    }
    for (const b of this.buildings) {
      if (b.owner === 'player') {
        const radius = b.def.radarRange || 5;
        this.fogRenderer.revealRadius(b.tx + b.def.width / 2, b.ty + b.def.height / 2, radius);
      }
    }
  }

  private render(): void {
    // Ensure visibility is up-to-date even when game is paused
    this.updateFogOfWar();

    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    ctx.save();
    this.camera.applyTransform(ctx);

    // 1. Terrain Layer & Cyclopean Foundation Slabs (World Coordinates)
    this.tileRenderer.render(ctx, this.camera, this.gridGraph);

    // 1b. Fallen Warriors battlefield decals
    for (const f of this.fallenWarriors) {
      const alpha = Math.max(0, Math.min(1, f.life / 3.0));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(f.x, f.y);
      ctx.rotate(f.angle);
      // Ground dust / blood mark
      ctx.fillStyle = f.owner === 'player' ? 'rgba(153, 27, 27, 0.45)' : 'rgba(30, 41, 59, 0.45)';
      ctx.beginPath();
      ctx.ellipse(0, 0, 10, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      // Fallen bronze shield and weapon on ground
      ctx.fillStyle = '#b45309';
      ctx.beginPath(); ctx.arc(-3, 1, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(0, -2, 9, 2);
      ctx.restore();
    }

    // 1c. Sea Peoples Landing War Galleys (sailing across western water, anchored at surf, or retreating)
    const shipAnim = Date.now() / 280;
    for (const ship of this.tacticalDirector.landingShips) {
      SVGAProceduralBank.drawSeaPeoplesShip(
        ctx,
        ship.x,
        ship.y,
        shipAnim + ship.waveNum * 2,
        ship.state,
        ship.facing,
        ship.gangplankDown
      );
    }

    // 2. Layer Buildings, Units & Mediterranean Cedars with Y-Sorting for 2.5D depth
    const renderList: Array<{ type: 'b' | 'u' | 'd'; y: number; item: any }> = [];
    for (const b of this.buildings) {
      renderList.push({ type: 'b', y: (b.ty + b.def.height) * TILE_SIZE, item: b });
    }
    for (const u of this.units) {
      renderList.push({ type: 'u', y: u.y, item: u });
    }
    for (const d of this.decorations) {
      renderList.push({ type: 'd', y: d.y * TILE_SIZE, item: d });
    }
    renderList.sort((a, b) => a.y - b.y);

    for (const ent of renderList) {
      if (ent.type === 'b') {
        this.renderBuilding(ctx, ent.item as BuildingEntity);
      } else if (ent.type === 'u') {
        this.renderUnit(ctx, ent.item as UnitEntity);
      } else {
        const d = ent.item as { x: number; y: number; type: string; current: number; max: number };
        const tx = Math.floor(d.x);
        const ty = Math.floor(d.y);
        if (this.fogRenderer.getFog(tx, ty) === 0) continue;
        if (d.type === 'cedar') {
          const wx = Math.round(d.x * TILE_SIZE - 40);
          const wy = Math.round(d.y * TILE_SIZE - 74);
          ctx.drawImage(this.tileRenderer.cedarTreeCanvas, wx, wy);
          if (d.current < d.max && d.current > 0) {
            // Mini timber reserve bar
            const barW = 30;
            const barH = 4;
            const bx = Math.round(d.x * TILE_SIZE - 15);
            const by = Math.round(d.y * TILE_SIZE + 4);
            ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
            ctx.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
            const fillW = Math.max(1, Math.floor((d.current / d.max) * barW));
            ctx.fillStyle = '#f59e0b';
            ctx.fillRect(bx, by, fillW, barH);
          }
        } else if (d.type === 'stump') {
          const stumpWx = Math.round(d.x * TILE_SIZE - 32);
          const stumpWy = Math.round(d.y * TILE_SIZE - 36);
          ctx.drawImage(this.tileRenderer.cedarStumpCanvas, stumpWx, stumpWy);
        } else if (d.type === 'boulder') {
          const boulderWx = Math.round(d.x * TILE_SIZE - 27);
          const boulderWy = Math.round(d.y * TILE_SIZE - 25);
          ctx.drawImage(this.tileRenderer.boulderCanvas, boulderWx, boulderWy);
        }
      }
    }

    // 3. In-flight combat projectiles (Parabolic ballistic arcs with shadow & rotation)
    for (const p of this.combat.projectiles) {
      let targetX = p.x;
      let targetY = p.y;
      if (p.targetIsBuilding) {
        const tb = this.buildings.find(b => b.id === p.targetId);
        if (tb) { targetX = tb.centerX; targetY = tb.centerY; }
      } else {
        const tu = this.units.find(u => u.id === p.targetId);
        if (tu) { targetX = tu.x; targetY = tu.y; }
      }
      const baseAngle = Math.atan2(targetY - p.y, targetX - p.x);

      // 3D Parabolic Ballistic Arc (Elevation above terrain)
      const progress = Math.min(1.0, (p.traveled || 0) / (p.totalDist || 180));
      const arcH = Math.sin(progress * Math.PI) * Math.min(50, (p.totalDist || 180) * 0.28);
      const renderY = p.y - arcH;

      // Ground shadow tracking beneath the projectile
      ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
      ctx.beginPath();
      ctx.ellipse(p.x, p.y + 4, 3, 1.5, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(p.x, renderY);
      // Pitch angle based on arc slope: noses down as it plunges
      const pitch = (progress - 0.5) * 0.6;
      ctx.rotate(baseAngle + pitch);

      if (p.kind === 'ballista_bolt') {
        // Heavy Siege Ballista Bolt: thick blackened cedar shaft, triangular forged iron barb, split leather vanes
        ctx.strokeStyle = '#292524';
        ctx.lineWidth = 3.0;
        ctx.beginPath();
        ctx.moveTo(-12, 0);
        ctx.lineTo(10, 0);
        ctx.stroke();

        // Forged Iron Barb
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.moveTo(18, 0);
        ctx.lineTo(8, -5);
        ctx.lineTo(10, 0);
        ctx.lineTo(8, 5);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(9, -0.75, 7, 1.5);

        // Stabilizer vanes
        ctx.fillStyle = '#78350f';
        ctx.beginPath();
        ctx.moveTo(-12, 0);
        ctx.lineTo(-16, -3.5);
        ctx.lineTo(-14, 0);
        ctx.lineTo(-16, 3.5);
        ctx.closePath();
        ctx.fill();
      } else if (p.kind === 'sling_stone') {
        // High-velocity river pebble with dust vapor trail
        ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.beginPath();
        ctx.arc(-6, 0, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#64748b';
        ctx.beginPath();
        ctx.arc(0, 0, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#cbd5e1';
        ctx.beginPath();
        ctx.arc(0.5, -0.5, 1.2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Ballistic arrow with wooden shaft, bronze head & white feathers
        ctx.strokeStyle = '#78350f';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(-8, 0);
        ctx.lineTo(6, 0);
        ctx.stroke();

        // White feather fletching
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.moveTo(-8, -2.5);
        ctx.lineTo(-4, 0);
        ctx.lineTo(-8, 2.5);
        ctx.closePath();
        ctx.fill();

        // Gleaming bronze arrowhead
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.moveTo(8, 0);
        ctx.lineTo(4, -2.5);
        ctx.lineTo(4, 2.5);
        ctx.closePath();
        ctx.fill();
      }

      ctx.restore();
    }

    // 3b. Combat hit sparks & battle particles
    for (const cp of this.combatParticles) {
      const alpha = Math.max(0, Math.min(1, cp.life / cp.maxLife));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = cp.color;
      ctx.fillRect(cp.x - cp.size / 2, cp.y - cp.size / 2, cp.size, cp.size);
      ctx.restore();
    }

    // 4. Fog of War
    this.fogRenderer.render(ctx, this.camera);

    // 5. Structure placement preview (Ghost blueprint)
    if (this.buildingToPlace) {
      const bDef = BUILDINGS[this.buildingToPlace];
      const mouseWorld = this.camera.screenToWorld(this.dragCurrent.x, this.dragCurrent.y);
      const ghostTx = Math.floor(mouseWorld.x / TILE_SIZE);
      const ghostTy = Math.floor(mouseWorld.y / TILE_SIZE);
      const gw = bDef.width * TILE_SIZE;
      const gh = bDef.height * TILE_SIZE;

      const canPlace = this.canPlaceBuilding(this.buildingToPlace, ghostTx, ghostTy);
      const hasFullFoundation = this.gridGraph.hasFoundationArea(ghostTx, ghostTy, bDef.width, bDef.height);
      const isSlab = this.buildingToPlace === 'cyclopean_slab';

      // 5a. Tile-by-tile grid cell overlay
      for (let dy = 0; dy < bDef.height; dy++) {
        for (let dx = 0; dx < bDef.width; dx++) {
          const cx = (ghostTx + dx) * TILE_SIZE;
          const cy = (ghostTy + dy) * TILE_SIZE;
          const curTile = this.tileRenderer.getTile(ghostTx + dx, ghostTy + dy);
          const hasSlab = this.gridGraph.hasFoundation(ghostTx + dx, ghostTy + dy);
          const isOcc = this.gridGraph.isBuildingOccupied(ghostTx + dx, ghostTy + dy);

          let cellColor = 'rgba(239, 68, 68, 0.35)'; // Red
          let cellBorder = '#ef4444';

          if (isSlab) {
            if (curTile !== 'water' && curTile !== 'cliff' && !curTile.startsWith('vein_') && !hasSlab && !isOcc) {
              cellColor = 'rgba(56, 189, 248, 0.35)';
              cellBorder = '#38bdf8';
            }
          } else {
            if (curTile !== 'water' && curTile !== 'cliff' && !curTile.startsWith('vein_') && !isOcc) {
              if (hasSlab) {
                cellColor = 'rgba(34, 197, 94, 0.4)'; // Green (Cyclopean foundation)
                cellBorder = '#22c55e';
              } else {
                cellColor = 'rgba(245, 158, 11, 0.35)'; // Amber (Unstable bare ground)
                cellBorder = '#f59e0b';
              }
            }
          }

          ctx.fillStyle = cellColor;
          ctx.fillRect(cx + 1, cy + 1, TILE_SIZE - 2, TILE_SIZE - 2);
          ctx.strokeStyle = cellBorder;
          ctx.lineWidth = 1;
          ctx.strokeRect(cx + 1, cy + 1, TILE_SIZE - 2, TILE_SIZE - 2);
        }
      }

      // 5b. Ghost building sprite
      ctx.save();
      ctx.globalAlpha = canPlace ? 0.75 : 0.45;
      const ghostSprite = SVGAProceduralBank.getBuildingSprite(this.buildingToPlace, 'player');
      if (ghostSprite) {
        ctx.drawImage(ghostSprite, ghostTx * TILE_SIZE, ghostTy * TILE_SIZE, gw, gh);
      }
      ctx.strokeStyle = canPlace ? (hasFullFoundation || isSlab ? '#2de0a5' : '#f59e0b') : '#ff4d4d';
      ctx.lineWidth = 2;
      ctx.strokeRect(ghostTx * TILE_SIZE, ghostTy * TILE_SIZE, gw, gh);
      ctx.restore();

      // 5c. Floating status badge above ghost building
      ctx.save();
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      const badgeY = ghostTy * TILE_SIZE - 12;
      let badgeText = '';
      let badgeBg = '#1c1917';
      let badgeBorder = '#ef4444';
      let badgeTextColor = '#f87171';

      if (!canPlace) {
        badgeText = '✗ BLOCKED TERRAIN';
      } else if (isSlab) {
        badgeText = '+ MEGALITHIC SLAB';
        badgeBorder = '#38bdf8';
        badgeTextColor = '#7dd3fc';
      } else if (hasFullFoundation) {
        badgeText = '✓ CYCLOPEAN SLAB (100% HP)';
        badgeBorder = '#22c55e';
        badgeTextColor = '#4ade80';
      } else if (bDef.requiresFoundation) {
        badgeText = '⚠ BARE GROUND (-50% HP)';
        badgeBorder = '#f59e0b';
        badgeTextColor = '#fbbf24';
      } else {
        badgeText = '✓ READY TO ERECT';
        badgeBorder = '#22c55e';
        badgeTextColor = '#4ade80';
      }

      const textW = ctx.measureText(badgeText).width;
      ctx.fillStyle = badgeBg;
      ctx.fillRect(ghostTx * TILE_SIZE + gw / 2 - textW / 2 - 6, badgeY - 11, textW + 12, 16);
      ctx.strokeStyle = badgeBorder;
      ctx.lineWidth = 1;
      ctx.strokeRect(ghostTx * TILE_SIZE + gw / 2 - textW / 2 - 6, badgeY - 11, textW + 12, 16);
      ctx.fillStyle = badgeTextColor;
      ctx.fillText(badgeText, ghostTx * TILE_SIZE + gw / 2, badgeY + 1);
      ctx.restore();
    }

    // Nocturnal Siege Atmosphere (Deep cobalt-indigo night tint with warm torch halo glows)
    if (this.currentScenario?.id === 'scenario_04_siege_kadesh_sea' || this.currentScenario?.map.biome === 'kadesh_night_siege') {
      ctx.save();
      // Night shadow overlay
      ctx.fillStyle = 'rgba(10, 15, 36, 0.46)';
      ctx.fillRect(0, 0, this.tileRenderer.width * TILE_SIZE, this.tileRenderer.height * TILE_SIZE);

      // Radial torchlight / brazier glows around key positions
      ctx.globalCompositeOperation = 'destination-out';
      // 1. Acropolis / Megaron warm hearth glow
      const acropolis = this.buildings.find(b => b.defId === 'acropolis' && b.hp > 0);
      if (acropolis) {
        const grad = ctx.createRadialGradient(acropolis.centerX, acropolis.centerY, 20, acropolis.centerX, acropolis.centerY, 180);
        grad.addColorStop(0, 'rgba(0, 0, 0, 0.65)');
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(acropolis.centerX, acropolis.centerY, 180, 0, Math.PI * 2);
        ctx.fill();
      }
      // 2. Watchtowers & war camp torchlight
      for (const b of this.buildings) {
        if (b.defId === 'watchtower' && b.hp > 0) {
          const grad = ctx.createRadialGradient(b.centerX, b.centerY, 10, b.centerX, b.centerY, 140);
          grad.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
          grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(b.centerX, b.centerY, 140, 0, Math.PI * 2);
          ctx.fill();
        } else if ((b.defId === 'sea_camp' || (b.defId === 'barracks' && b.owner === 'sea_peoples')) && b.hp > 0) {
          const grad = ctx.createRadialGradient(b.centerX, b.centerY, 15, b.centerX, b.centerY, 150);
          grad.addColorStop(0, 'rgba(0, 0, 0, 0.60)');
          grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(b.centerX, b.centerY, 150, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();

      // Soft warm amber ambient tint over watchtowers
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (const b of this.buildings) {
        if (b.defId === 'watchtower' && b.hp > 0) {
          const grad = ctx.createRadialGradient(b.centerX, b.centerY, 5, b.centerX, b.centerY, 90);
          grad.addColorStop(0, 'rgba(251, 191, 36, 0.18)');
          grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(b.centerX, b.centerY, 90, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    } else if (this.currentScenario?.id === 'scenario_05_silence_great_kings' || this.currentScenario?.map.biome === 'cyclopean_ruins') {
      // Twilight of Empires: Smoky amber-copper dusk tint with glowing fire embers rising from ruins
      ctx.save();
      ctx.fillStyle = 'rgba(45, 20, 10, 0.28)'; // Warm smoky copper-amber dusk
      ctx.fillRect(0, 0, this.tileRenderer.width * TILE_SIZE, this.tileRenderer.height * TILE_SIZE);

      // Warm fire and hearth glows around Acropolis, Foundries, and War Camps
      ctx.globalCompositeOperation = 'screen';
      for (const b of this.buildings) {
        if (b.hp > 0 && (b.defId === 'acropolis' || b.defId === 'bronze_foundry' || b.defId === 'sea_camp' || b.defId === 'watchtower' || b.defId === 'iron_bastion')) {
          const grad = ctx.createRadialGradient(b.centerX, b.centerY, 10, b.centerX, b.centerY, 130);
          grad.addColorStop(0, 'rgba(255, 140, 40, 0.32)');
          grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(b.centerX, b.centerY, 130, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();

      // Render dedicated Golden Title Banner above the Central Stronghold / Acropolis
      const stronghold = this.buildings.find(b => b.owner === 'player' && b.defId === 'acropolis' && b.hp > 0);
      if (stronghold) {
        ctx.save();
        const bx = stronghold.centerX;
        const by = stronghold.centerY - (stronghold.def.height * TILE_SIZE) / 2 - 16;
        ctx.font = 'bold 12px "Cinzel", serif';
        ctx.textAlign = 'center';
        const title = `🏛️ ${(stronghold.customName || 'CENTRAL ACROPOLIS').toUpperCase()}`;
        const tw = ctx.measureText(title).width;
        ctx.fillStyle = 'rgba(16, 11, 7, 0.90)';
        ctx.fillRect(bx - tw / 2 - 10, by - 14, tw + 20, 20);
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx - tw / 2 - 10, by - 14, tw + 20, 20);
        ctx.fillStyle = '#ffd166';
        ctx.fillText(title, bx, by);
        ctx.restore();
      }

      if (this.currentScenario?.id === 'scenario_05_silence_great_kings') {
        // Render dedicated Cyan Title Banner above the Ruined Merchant Tin Vault at (34, 18)
        ctx.save();
        const vx = (34 + 1) * TILE_SIZE;
        const vy = 18 * TILE_SIZE - 12;
        ctx.font = 'bold 11px "Cinzel", serif';
        ctx.textAlign = 'center';
        const vTitle = '🏺 RUINED MERCHANT VAULT (TIN)';
        const vtw = ctx.measureText(vTitle).width;
        ctx.fillStyle = 'rgba(10, 18, 25, 0.90)';
        ctx.fillRect(vx - vtw / 2 - 8, vy - 13, vtw + 16, 18);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(vx - vtw / 2 - 8, vy - 13, vtw + 16, 18);
        ctx.fillStyle = '#38bdf8';
        ctx.fillText(vTitle, vx, vy);
        ctx.restore();
      }
    }

    // 6. Floating text visual FX (World coordinates)
    for (const ft of this.floatingTexts) {
      const alpha = Math.max(0, Math.min(1, ft.life / 0.4));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = '900 12px monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#0f0b08';
      ctx.fillText(ft.text, ft.x + 1, ft.y + 1);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y);
      ctx.restore();
    }

    ctx.restore(); // Restore world transform

    // 6. Box selection dragging rectangle (Screen space)
    if (this.isDraggingBox) {
      ctx.strokeStyle = '#2de0a5';
      ctx.lineWidth = 1;
      const x = Math.min(this.dragStart.x, this.dragCurrent.x);
      const y = Math.min(this.dragStart.y, this.dragCurrent.y);
      const w = Math.abs(this.dragStart.x - this.dragCurrent.x);
      const h = Math.abs(this.dragStart.y - this.dragCurrent.y);
      ctx.strokeRect(x, y, w, h);
    }

    // 7. Tactical Minimap HUD with Wildlife Lion ping
    this.hud.renderMinimap(
      this.camera,
      this.units,
      this.buildings,
      this.tileRenderer.width,
      this.tileRenderer.height,
      this.wildlifeDirector?.minimapAlertPing
    );
  }

  private renderBuilding(ctx: CanvasRenderingContext2D, b: BuildingEntity): void {
    const drawX = b.tx * TILE_SIZE;
    const drawY = b.ty * TILE_SIZE;
    const bw = b.def.width * TILE_SIZE;
    const bh = b.def.height * TILE_SIZE;

    // Cyclopean slabs are rendered natively on the ground terrain layer
    if (b.defId === 'cyclopean_slab') {
      if (b.isSelected) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.strokeRect(drawX, drawY, bw, bh);
      }
      return;
    }

    // 1. Megalithic Foundation Plinth (Dune II Style Anchor)
    if (b.hasFoundation) {
      ctx.fillStyle = '#3a342c';
      ctx.fillRect(drawX - 2, drawY + bh - 4, bw + 4, 6);
      ctx.strokeStyle = '#6b5c4b';
      ctx.lineWidth = 1;
      ctx.strokeRect(drawX - 2, drawY + bh - 4, bw + 4, 6);
      // Bronze cramps / anchor pins
      ctx.fillStyle = '#b45309';
      ctx.fillRect(drawX + 6, drawY + bh - 3, 4, 4);
      ctx.fillRect(drawX + bw - 10, drawY + bh - 3, 4, 4);
    } else if (b.def.requiresFoundation) {
      // Unstable bare ground: sand drifts encroaching on base
      ctx.fillStyle = 'rgba(201, 162, 99, 0.65)';
      ctx.beginPath();
      ctx.moveTo(drawX - 2, drawY + bh);
      ctx.lineTo(drawX + 10, drawY + bh - 5);
      ctx.lineTo(drawX + 16, drawY + bh);
      ctx.fill();
    }

    // 2. Active Construction Site vs Completed Structure
    if (b.buildProgress < 1.0) {
      // Construction foundation floor
      ctx.fillStyle = '#33271e';
      ctx.fillRect(drawX, drawY, bw, bh);

      // Progressive vertical reveal of the building sprite
      const visibleH = Math.max(4, Math.floor(bh * b.buildProgress));
      ctx.save();
      ctx.beginPath();
      ctx.rect(drawX, drawY + bh - visibleH, bw, visibleH);
      ctx.clip();
      const sprite = SVGAProceduralBank.getBuildingSprite(b.defId, b.owner);
      if (sprite) {
        ctx.drawImage(sprite, drawX, drawY, bw, bh);
      }
      ctx.restore();

      // Bronze Age Cedar Scaffolding Lattice
      ctx.strokeStyle = '#78350f';
      ctx.lineWidth = 1.5;
      // Vertical scaffold poles
      for (let px = 8; px < bw; px += 24) {
        ctx.beginPath();
        ctx.moveTo(drawX + px, drawY - 4);
        ctx.lineTo(drawX + px, drawY + bh);
        ctx.stroke();
      }
      // Horizontal planks
      for (let py = 12; py < bh; py += 18) {
        ctx.beginPath();
        ctx.moveTo(drawX - 2, drawY + py);
        ctx.lineTo(drawX + bw + 2, drawY + py);
        ctx.stroke();
      }
      // Diagonal X-bracing across bays
      ctx.strokeStyle = 'rgba(146, 64, 14, 0.6)';
      ctx.lineWidth = 1;
      for (let px = 8; px + 24 <= bw; px += 24) {
        ctx.beginPath();
        ctx.moveTo(drawX + px, drawY + 8);
        ctx.lineTo(drawX + px + 24, drawY + bh - 4);
        ctx.moveTo(drawX + px + 24, drawY + 8);
        ctx.lineTo(drawX + px, drawY + bh - 4);
        ctx.stroke();
      }

      // Flying sparks / stone chips at working line
      const workY = drawY + bh - visibleH;
      ctx.fillStyle = '#fef08a';
      for (let s = 0; s < 3; s++) {
        ctx.fillRect(drawX + Math.random() * bw, workY - Math.random() * 6, 2, 2);
      }

      // Construction Progress Bar
      const barW = Math.min(bw, 48);
      const barX = drawX + (bw - barW) / 2;
      const barY = drawY - 14;

      ctx.fillStyle = '#110d08';
      ctx.fillRect(barX, barY, barW, 6);
      ctx.strokeStyle = '#594a3b';
      ctx.lineWidth = 1;
      ctx.strokeRect(barX, barY, barW, 6);

      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(barX + 1, barY + 1, Math.max(0, (barW - 2) * b.buildProgress), 4);

      // Percentage label
      ctx.fillStyle = '#fef08a';
      ctx.font = 'bold 9px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.floor(b.buildProgress * 100)}%`, drawX + bw / 2, barY - 2);
    } else {
      // Completed Structure
      const sprite = SVGAProceduralBank.getBuildingSprite(b.defId, b.owner);
      if (sprite) {
        ctx.drawImage(sprite, drawX, drawY, bw, bh);
      } else {
        ctx.fillStyle = b.owner === 'player' ? '#8a6234' : '#692d2d';
        ctx.fillRect(drawX, drawY, bw, bh);
      }

      // Dynamic waving cloth banner (Acropolis / Barracks)
      if (b.defId === 'acropolis' || b.defId === 'barracks') {
        const wave = Math.sin(Date.now() / 200 + b.id) * 2.5;
        ctx.fillStyle = b.owner === 'player' ? '#dc2626' : '#2563eb';
        ctx.fillRect(drawX + 12, drawY + 6, 3, 24);
        ctx.beginPath();
        ctx.moveTo(drawX + 15, drawY + 7);
        ctx.lineTo(drawX + 30, drawY + 10 + wave);
        ctx.lineTo(drawX + 15, drawY + 17);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Selection border and HP bar
    const isIndestructible = Boolean(b.def.indestructible || b.defId === 'lion_den');
    if (b.isSelected) {
      ctx.strokeStyle = b.owner === 'player' ? '#4ade80' : (isIndestructible || b.owner === 'neutral' ? '#94a3b8' : '#f87171');
      ctx.lineWidth = 2;
      ctx.strokeRect(drawX, drawY, bw, bh);
    }

    if (!isIndestructible && (b.isSelected || b.hp < b.maxHp)) {
      const hpPct = Math.max(0, b.hp / b.maxHp);
      ctx.fillStyle = '#1c0909';
      ctx.fillRect(drawX, drawY - 7, bw, 5);
      ctx.strokeStyle = '#594a3b';
      ctx.strokeRect(drawX, drawY - 7, bw, 5);
      ctx.fillStyle = hpPct > 0.5 ? '#2b9348' : (hpPct > 0.25 ? '#eab308' : '#ef4444');
      ctx.fillRect(drawX + 1, drawY - 6, Math.max(0, (bw - 2) * hpPct), 3);
    }

    // Live training progress bar over building
    if (b.buildProgress >= 1.0 && b.trainingQueue && b.trainingQueue.length > 0) {
      const current = b.trainingQueue[0];
      const trainPct = Math.max(0, Math.min(1, 1 - current.remainingTime / current.totalTime));
      const isHaltedAt100 = b.isSpawnBlocked && current.remainingTime <= 0;
      const barY = (b.isSelected || b.hp < b.maxHp) ? drawY - 14 : drawY - 7;
      ctx.fillStyle = '#111827';
      ctx.fillRect(drawX, barY, bw, 4);
      ctx.strokeStyle = isHaltedAt100 ? '#f87171' : '#38bdf8';
      ctx.lineWidth = 0.8;
      ctx.strokeRect(drawX, barY, bw, 4);
      ctx.fillStyle = isHaltedAt100 ? '#ef4444' : '#0284c7';
      ctx.fillRect(drawX + 1, barY + 1, Math.max(0, (bw - 2) * trainPct), 2);
    }
  }

  private renderUnit(ctx: CanvasRenderingContext2D, u: UnitEntity): void {
    const drawX = Math.round(u.x);
    const drawY = Math.round(u.y);

    // Selection ring (original prototype green/red ellipse)
    if (u.isSelected) {
      ctx.strokeStyle = u.owner === 'player' ? '#4ade80' : '#f87171';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(drawX, drawY + 12, 16, 8, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Dynamic animated unit with walking bob, thrusting attack, and cargo level
    SVGAProceduralBank.drawAnimatedUnit(ctx, u, drawX, drawY);

    // HP bar if wounded or selected
    const hasHpBar = u.isSelected || u.hp < u.maxHp;
    if (hasHpBar) {
      const hpPct = Math.max(0, u.hp / u.maxHp);
      ctx.fillStyle = '#1c0909';
      ctx.fillRect(drawX - 12, drawY - 16, 24, 4);
      ctx.strokeStyle = '#594a3b';
      ctx.strokeRect(drawX - 12, drawY - 16, 24, 4);
      ctx.fillStyle = hpPct > 0.5 ? '#2b9348' : (hpPct > 0.25 ? '#eab308' : '#ef4444');
      ctx.fillRect(drawX - 11, drawY - 15, Math.max(0, 22 * hpPct), 2);
    }

    // Cargo progress bar & status indicator for worker/donkey caravan
    if (u.def.category === 'worker' && (u.currentCargoAmount > 0 || u.state === 'HARVESTING' || u.isSelected || u.state === 'WAITING_STORAGE')) {
      const maxCargo = u.def.cargoCapacity || 120;
      const cargoPct = Math.min(1.0, u.currentCargoAmount / maxCargo);
      const barY = drawY - (hasHpBar ? 23 : 16);

      ctx.fillStyle = '#110d08';
      ctx.fillRect(drawX - 14, barY, 28, 4);
      ctx.strokeStyle = '#604c38';
      ctx.lineWidth = 1;
      ctx.strokeRect(drawX - 14, barY, 28, 4);

      const oreColor = u.currentCargoType === 'tin' ? '#7dd3fc' :
                       (u.currentCargoType === 'copper' ? '#2de0a5' :
                       (u.currentCargoType === 'stone' ? '#e2e8f0' :
                       (u.currentCargoType === 'timber' ? '#f59e0b' : '#cbd5e1')));
      ctx.fillStyle = oreColor;
      ctx.fillRect(drawX - 13, barY + 1, Math.max(0, 26 * cargoPct), 2);

      // Flashing golden mining pulse dot
      if (u.state === 'HARVESTING') {
        const pulse = Math.sin(Date.now() / 100) * 0.5 + 0.5;
        ctx.fillStyle = `rgba(253, 224, 71, ${0.4 + pulse * 0.6})`;
        ctx.beginPath();
        ctx.arc(drawX + 17, barY + 2, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Red flashing FULL indicator when depot cannot accept more cargo
      if (u.state === 'WAITING_STORAGE') {
        const pulse = Math.sin(Date.now() / 150) * 0.5 + 0.5;
        ctx.fillStyle = `rgba(239, 68, 68, ${0.6 + pulse * 0.4})`;
        ctx.font = 'bold 8px monospace';
        ctx.fillText('FULL', drawX - 9, barY - 2);
      }
    }
  }

  private gameLoop(timestamp: number): void {
    if (!this.lastTime) this.lastTime = timestamp;
    const rawDt = Math.min(0.1, (timestamp - this.lastTime) / 1000);
    this.lastTime = timestamp;

    if (!this.isGamePaused) {
      const dt = rawDt * this.gameSpeedMultiplier;
      this.update(dt);
    }
    this.render();

    requestAnimationFrame((t) => this.gameLoop(t));
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new GameApp();
  app.init().catch(console.error);
});
