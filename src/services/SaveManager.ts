import { CAMPAIGN_SCENARIOS } from '../data/campaignActs.ts';
import { FactionId, GridCoord, ResourcePool, UnitState, Vector2, WaveDefinition } from '../data/types.ts';
import { TrainingQueueItem } from '../entities/BuildingEntity.ts';
import { LandingShip } from '../ai/TacticalDirector.ts';
import { MissionStats, ObjectiveProgress } from '../campaign/ObjectiveManager.ts';

export interface SerializedBuilding {
  id: number;
  defId: string;
  owner: FactionId;
  tx: number;
  ty: number;
  hp: number;
  maxHp: number;
  hasFoundation: boolean;
  buildProgress: number;
  attackCooldown: number;
  trainingQueue: TrainingQueueItem[];
  isSpawnBlocked: boolean;
  hasWarnedSpawnBlocked: boolean;
  customName?: string;
  customDescription?: string;
}

export interface SerializedUnit {
  id: number;
  defId: string;
  owner: FactionId;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  state: UnitState;
  path: Vector2[];
  targetEntityId: number | null;
  targetPosition: Vector2 | null;
  targetMineCoord: GridCoord | null;
  currentCargoType: string | null;
  currentCargoAmount: number;
  lastHarvestCoord: GridCoord | null;
  lastCargoType: string | null;
  targetDropoffBuildingId: number | null;
  isManualDropoffOrder: boolean;
  harvestCooldown: number;
  harvestAnimationTimer: number;
  attackCooldown: number;
  isHalted: boolean;
  isAttackMove: boolean;
}

export interface SerializedVein {
  tx: number;
  ty: number;
  current: number;
  max: number;
  type: 'copper' | 'tin' | 'stone' | 'iron';
}

export interface TacticalDirectorSnapshot {
  waves: WaveDefinition[];
  elapsedTime: number;
  nextEntityId: number;
  landingShips: LandingShip[];
  totalShipsLanded: number;
  totalWavesSpawned: number;
  totalWavesCount: number;
  waveUnitIds: Array<[number, number[]]>;
  waveRepelled: number[];
  campSpawnTimers: Array<[number, number]>;
  forceFinalWave: boolean;
}

export interface WildlifeDirectorSnapshot {
  denTx: number;
  denTy: number;
  isLionSlain: boolean;
  sortiesCompleted: number;
  nextSortieTimer: number;
  sortieDurationTimer: number;
  isSortieActive: boolean;
  activeLionId: number | null;
}

export interface ObjectiveManagerSnapshot {
  objectives: ObjectiveProgress[];
  stats: MissionStats;
  isGameOver: boolean;
  hadFoundryAtStart: boolean;
  hadBarracksAtStart: boolean;
  hadStablesAtStart: boolean;
  hadAmbushCampAtStart: boolean;
  warlordSlain: boolean;
  totalWaves: number;
  unitsTrainedCount: Array<[string, number]>;
}

export interface BattleSnapshot {
  schemaVersion: number;
  savedAt: string;
  scenarioId: string;
  scenarioTitle: string;
  elapsedSeconds: number;
  nextEntityId: number;
  hasWarnedWatchtower: boolean;
  camera: { x: number; y: number; zoom: number };
  resources: ResourcePool;
  fogState: string;
  veinReserves: SerializedVein[];
  decorations: Array<{ x: number; y: number; type: string; current: number; max: number }>;
  buildings: SerializedBuilding[];
  units: SerializedUnit[];
  tactical: TacticalDirectorSnapshot;
  wildlife: WildlifeDirectorSnapshot | null;
  objectives: ObjectiveManagerSnapshot;
}

export interface ExportedSaveFile {
  format: 'ashes_of_bronze_save';
  schemaVersion: number;
  exportedAt: string;
  campaign: CampaignSaveData;
  battle: BattleSnapshot | null;
}

export interface ChronicleRecord {
  scenarioId: string;
  title: string;
  act: number;
  entry: string;
  dateCompleted: string;
  bestTimeSeconds: number;
}

export interface GameSettings {
  bgmVolume: number;   // 0.0 to 1.0
  sfxVolume: number;   // 0.0 to 1.0
  isMuted: boolean;
  gameSpeed: number;   // 1.0, 1.5, 2.0
  panSpeed: number;    // pixels/sec
}

export interface CampaignSaveData {
  version: number;
  currentScenarioId: string;
  completedScenarios: string[];
  chronicles: ChronicleRecord[];
  settings: GameSettings;
  hasSeenPrologue?: boolean;
}

const STORAGE_KEY = 'ashes_of_bronze_save_v2';
const BATTLE_SLOT_KEY = 'ashes_of_bronze_battle_slot_v1';
const AUTOLOAD_BATTLE_SESSION_KEY = 'ashes_of_bronze_autoload_battle';
export const BATTLE_SNAPSHOT_SCHEMA_VERSION = 1;

const DEFAULT_SETTINGS: GameSettings = {
  bgmVolume: 0.7,
  sfxVolume: 0.85,
  isMuted: false,
  gameSpeed: 1.0,
  panSpeed: 650
};

const DEFAULT_SAVE: CampaignSaveData = {
  version: 2,
  currentScenarioId: 'scenario_01_horned_sails',
  completedScenarios: [],
  chronicles: [],
  settings: DEFAULT_SETTINGS
};

export class SaveManager {
  private static instance: SaveManager;
  private data: CampaignSaveData = DEFAULT_SAVE;

  private constructor() {
    this.load();
  }

  public static get(): SaveManager {
    if (!SaveManager.instance) {
      SaveManager.instance = new SaveManager();
    }
    return SaveManager.instance;
  }

  public load(): CampaignSaveData {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.version === DEFAULT_SAVE.version) {
          this.data = {
            ...DEFAULT_SAVE,
            ...parsed,
            completedScenarios: Array.isArray(parsed.completedScenarios) ? [...parsed.completedScenarios] : [],
            chronicles: Array.isArray(parsed.chronicles) ? [...parsed.chronicles] : [],
            settings: { ...DEFAULT_SETTINGS, ...parsed.settings }
          };
          // Ensure currentScenarioId never points to a locked scenario
          if (!this.isScenarioUnlocked(this.data.currentScenarioId)) {
            this.data.currentScenarioId = this.getHighestUnlockedScenarioId();
            this.save();
          }
          return this.data;
        }
      }
    } catch (e) {
      console.warn('Could not load save data from localStorage, using defaults:', e);
    }
    this.data = {
      ...DEFAULT_SAVE,
      completedScenarios: [],
      chronicles: [],
      settings: { ...DEFAULT_SETTINGS }
    };
    this.save();
    return this.data;
  }

  public save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch (e) {
      console.error('Failed to save game data to localStorage:', e);
    }
  }

  public getData(): CampaignSaveData {
    return this.data;
  }

  public getHighestUnlockedScenarioId(): string {
    for (let i = 0; i < CAMPAIGN_SCENARIOS.length; i++) {
      const sc = CAMPAIGN_SCENARIOS[i];
      if (!this.isScenarioCompleted(sc.id)) {
        return sc.id;
      }
    }
    return CAMPAIGN_SCENARIOS[CAMPAIGN_SCENARIOS.length - 1]?.id || 'scenario_01_horned_sails';
  }

  public getCurrentScenarioId(): string {
    const id = this.data.currentScenarioId || 'scenario_01_horned_sails';
    if (!this.isScenarioUnlocked(id)) {
      const fallback = this.getHighestUnlockedScenarioId();
      this.data.currentScenarioId = fallback;
      this.save();
      return fallback;
    }
    return id;
  }

  public setCurrentScenarioId(scenarioId: string): boolean {
    if (!this.isScenarioUnlocked(scenarioId)) {
      console.warn(`Blocked setting locked scenario as current: ${scenarioId}`);
      return false;
    }
    this.data.currentScenarioId = scenarioId;
    this.save();
    return true;
  }

  public getSettings(): GameSettings {
    return this.data.settings;
  }

  public updateSettings(partial: Partial<GameSettings>): void {
    this.data.settings = { ...this.data.settings, ...partial };
    this.save();
  }

  public isScenarioCompleted(scenarioId: string): boolean {
    return this.data.completedScenarios.includes(scenarioId);
  }

  public unmarkScenarioCompleted(scenarioId: string): void {
    const idx = this.data.completedScenarios.indexOf(scenarioId);
    let changed = false;
    if (idx >= 0) {
      this.data.completedScenarios.splice(idx, 1);
      changed = true;
    }
    if (!this.isScenarioUnlocked(this.data.currentScenarioId)) {
      this.data.currentScenarioId = this.isScenarioUnlocked(scenarioId)
        ? scenarioId
        : this.getHighestUnlockedScenarioId();
      changed = true;
    }
    if (changed) {
      this.save();
    }
  }

  public isScenarioUnlocked(scenarioId: string): boolean {
    const idx = CAMPAIGN_SCENARIOS.findIndex(s => s.id === scenarioId);
    if (idx < 0) return false;
    if (idx === 0) return true; // First scenario is always unlocked
    // Every previous scenario in sequence must be completed
    for (let i = 0; i < idx; i++) {
      if (!this.isScenarioCompleted(CAMPAIGN_SCENARIOS[i].id)) {
        return false;
      }
    }
    return true;
  }

  public hasSeenPrologue(): boolean {
    return !!this.data.hasSeenPrologue;
  }

  public setHasSeenPrologue(seen: boolean): void {
    this.data.hasSeenPrologue = seen;
    this.save();
  }

  public markScenarioCompleted(
    scenarioId: string,
    nextScenarioId: string | null,
    chronicle: Omit<ChronicleRecord, 'dateCompleted'>
  ): void {
    if (!this.data.completedScenarios.includes(scenarioId)) {
      this.data.completedScenarios.push(scenarioId);
    }

    if (nextScenarioId) {
      this.data.currentScenarioId = nextScenarioId;
    }

    const existingIndex = this.data.chronicles.findIndex(c => c.scenarioId === scenarioId);
    const record: ChronicleRecord = {
      ...chronicle,
      dateCompleted: new Date().toLocaleDateString('en-GB')
    };

    if (existingIndex >= 0) {
      if (chronicle.bestTimeSeconds < this.data.chronicles[existingIndex].bestTimeSeconds) {
        this.data.chronicles[existingIndex] = record;
      }
    } else {
      this.data.chronicles.push(record);
    }

    this.save();
  }

  public resetAllProgress(): void {
    this.data = {
      ...DEFAULT_SAVE,
      completedScenarios: [],
      chronicles: [],
      settings: { ...this.data.settings }
    };
    this.save();
    this.clearBattleSnapshot();
  }

  // =========================================================================
  // IN-BATTLE QUICK SAVE SLOT (localStorage) & FILE EXPORT / IMPORT
  // =========================================================================

  public saveBattleSnapshot(snapshot: BattleSnapshot): boolean {
    try {
      localStorage.setItem(BATTLE_SLOT_KEY, JSON.stringify(snapshot));
      return true;
    } catch (e) {
      console.error('Failed to save battle snapshot to localStorage:', e);
      return false;
    }
  }

  public getBattleSnapshot(): BattleSnapshot | null {
    try {
      const raw = localStorage.getItem(BATTLE_SLOT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as BattleSnapshot;
      if (!this.isValidBattleSnapshot(parsed)) return null;
      return parsed;
    } catch (e) {
      console.warn('Could not parse saved battle snapshot:', e);
      return null;
    }
  }

  public hasBattleSnapshot(): boolean {
    const snap = this.getBattleSnapshot();
    return snap !== null && this.isScenarioUnlocked(snap.scenarioId);
  }

  public clearBattleSnapshot(): void {
    try {
      localStorage.removeItem(BATTLE_SLOT_KEY);
      sessionStorage.removeItem(AUTOLOAD_BATTLE_SESSION_KEY);
    } catch (e) {
      console.warn('Failed to clear battle snapshot:', e);
    }
  }

  public requestAutoloadBattle(): void {
    try {
      sessionStorage.setItem(AUTOLOAD_BATTLE_SESSION_KEY, '1');
    } catch (e) {
      console.warn('Failed to set autoload session flag:', e);
    }
  }

  public consumeAutoloadBattleRequest(): boolean {
    try {
      const flag = sessionStorage.getItem(AUTOLOAD_BATTLE_SESSION_KEY);
      if (flag === '1') {
        sessionStorage.removeItem(AUTOLOAD_BATTLE_SESSION_KEY);
        return true;
      }
    } catch (e) {
      console.warn('Failed to read autoload session flag:', e);
    }
    return false;
  }

  public isValidBattleSnapshot(obj: any): obj is BattleSnapshot {
    if (!obj || typeof obj !== 'object') return false;
    if (obj.schemaVersion !== BATTLE_SNAPSHOT_SCHEMA_VERSION) return false;
    if (typeof obj.scenarioId !== 'string' || !CAMPAIGN_SCENARIOS.some(s => s.id === obj.scenarioId)) return false;
    if (!Array.isArray(obj.buildings) || !Array.isArray(obj.units)) return false;
    if (!obj.resources || typeof obj.resources !== 'object') return false;
    if (typeof obj.fogState !== 'string') return false;
    if (!obj.tactical || !obj.objectives) return false;
    return true;
  }

  public buildExportedSaveFile(battleOverride?: BattleSnapshot | null): ExportedSaveFile {
    const battle = battleOverride !== undefined ? battleOverride : this.getBattleSnapshot();
    return {
      format: 'ashes_of_bronze_save',
      schemaVersion: BATTLE_SNAPSHOT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      campaign: {
        ...this.data,
        completedScenarios: [...this.data.completedScenarios],
        chronicles: [...this.data.chronicles],
        settings: { ...this.data.settings }
      },
      battle
    };
  }

  public importSaveFileJson(jsonText: string): { ok: boolean; error?: string; hasBattle?: boolean; scenarioId?: string } {
    let parsed: any;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      return { ok: false, error: 'Invalid JSON file.' };
    }

    // Support either full ExportedSaveFile wrapper or a raw BattleSnapshot
    if (parsed && parsed.format === 'ashes_of_bronze_save') {
      if (parsed.schemaVersion !== BATTLE_SNAPSHOT_SCHEMA_VERSION) {
        return { ok: false, error: `Unsupported save file version (${parsed.schemaVersion}).` };
      }
      if (!parsed.campaign || typeof parsed.campaign !== 'object') {
        return { ok: false, error: 'Save file is missing campaign data.' };
      }

      const validScenarioIds = new Set(CAMPAIGN_SCENARIOS.map(s => s.id));
      const completed = Array.isArray(parsed.campaign.completedScenarios)
        ? parsed.campaign.completedScenarios.filter((id: any) => typeof id === 'string' && validScenarioIds.has(id))
        : [];
      const chronicles = Array.isArray(parsed.campaign.chronicles) ? parsed.campaign.chronicles : [];

      this.data = {
        ...DEFAULT_SAVE,
        currentScenarioId: typeof parsed.campaign.currentScenarioId === 'string' ? parsed.campaign.currentScenarioId : 'scenario_01_horned_sails',
        completedScenarios: completed,
        chronicles,
        hasSeenPrologue: Boolean(parsed.campaign.hasSeenPrologue),
        settings: { ...DEFAULT_SETTINGS, ...(parsed.campaign.settings || {}) }
      };

      if (!this.isScenarioUnlocked(this.data.currentScenarioId)) {
        this.data.currentScenarioId = this.getHighestUnlockedScenarioId();
      }
      this.save();

      if (parsed.battle) {
        if (!this.isValidBattleSnapshot(parsed.battle)) {
          return { ok: false, error: 'Save file contains corrupted battle state.' };
        }
        if (!this.isScenarioUnlocked(parsed.battle.scenarioId)) {
          this.clearBattleSnapshot();
          return { ok: true, hasBattle: false, scenarioId: this.data.currentScenarioId };
        }
        this.saveBattleSnapshot(parsed.battle);
        this.setCurrentScenarioId(parsed.battle.scenarioId);
        return { ok: true, hasBattle: true, scenarioId: parsed.battle.scenarioId };
      }

      this.clearBattleSnapshot();
      return { ok: true, hasBattle: false, scenarioId: this.data.currentScenarioId };
    }

    if (this.isValidBattleSnapshot(parsed)) {
      if (!this.isScenarioUnlocked(parsed.scenarioId)) {
        return { ok: false, error: 'That battle save belongs to a scenario that is still locked in your campaign.' };
      }
      this.saveBattleSnapshot(parsed);
      this.setCurrentScenarioId(parsed.scenarioId);
      return { ok: true, hasBattle: true, scenarioId: parsed.scenarioId };
    }

    return { ok: false, error: 'Unrecognized Ashes of Bronze save file format.' };
  }
}
