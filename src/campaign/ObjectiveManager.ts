import { EventBus } from '../core/EventBus.ts';
import { BuildingEntity } from '../entities/BuildingEntity.ts';
import { UnitEntity } from '../entities/UnitEntity.ts';
import { EconomySystem } from '../systems/EconomySystem.ts';
import { TacticalDirector } from '../ai/TacticalDirector.ts';
import { ScenarioData } from '../data/types.ts';
import type { ObjectiveManagerSnapshot } from '../services/SaveManager.ts';

export interface ObjectiveProgress {
  id: string;
  type: string;
  description: string;
  isPrimary: boolean;
  targetId?: string;
  targetAmount?: number;
  currentAmount?: number;
  isCompleted: boolean;
  isFailed: boolean;
}

export interface MissionStats {
  elapsedSeconds: number;
  tinHarvested: number;
  enemiesSlain: number;
  friendlyCasualties: number;
  buildingsErected: number;
}

export class ObjectiveManager {
  public objectives: ObjectiveProgress[] = [];
  public stats: MissionStats = {
    elapsedSeconds: 0,
    tinHarvested: 0,
    enemiesSlain: 0,
    friendlyCasualties: 0,
    buildingsErected: 0
  };

  public isGameOver: boolean = false;
  private hadFoundryAtStart: boolean = false;
  private hadBarracksAtStart: boolean = false;
  private hadStablesAtStart: boolean = false;
  private hadAmbushCampAtStart: boolean = false;
  public warlordSlain: boolean = false;
  public totalWaves: number = 3;
  private unitsTrainedCount: Map<string, number> = new Map();

  constructor(scenario: ScenarioData) {
    this.initFromScenario(scenario);
  }

  private initFromScenario(scenario: ScenarioData): void {
    const rawObjs = scenario.objectives;

    if (rawObjs?.primary) {
      for (const obj of rawObjs.primary) {
        if (obj.id === 'destroy_forest_ambush') {
          this.hadAmbushCampAtStart = true;
        }
        if (obj.id === 'keep_barracks_alive') {
          this.hadBarracksAtStart = true;
        }
        if (obj.id === 'keep_foundry_alive') {
          this.hadFoundryAtStart = true;
        }
        this.objectives.push({
          id: obj.id,
          type: obj.type,
          description: obj.description,
          isPrimary: true,
          targetId: obj.targetId,
          targetAmount: obj.targetAmount || obj.targetSeconds || 1,
          currentAmount: 0,
          isCompleted: false,
          isFailed: false
        });
      }
    }

    if (rawObjs?.secondary) {
      for (const obj of rawObjs.secondary) {
        if (obj.id === 'destroy_forest_ambush') {
          this.hadAmbushCampAtStart = true;
        }
        if (obj.id === 'keep_barracks_alive') {
          this.hadBarracksAtStart = true;
        }
        if (obj.id === 'keep_foundry_alive') {
          this.hadFoundryAtStart = true;
        }
        this.objectives.push({
          id: obj.id,
          type: obj.type,
          description: obj.description,
          isPrimary: false,
          targetId: obj.targetId,
          targetAmount: obj.targetAmount || 1,
          currentAmount: 0,
          isCompleted: false,
          isFailed: false
        });
      }
    }

    if (scenario.opponents?.[0]?.waves) {
      this.totalWaves = scenario.opponents[0].waves.length;
    }
  }

  public recordBuildingErected(defId: string): void {
    this.stats.buildingsErected++;
    if (defId === 'bronze_foundry') {
      this.hadFoundryAtStart = true;
    }
    if (defId === 'barracks') {
      this.hadBarracksAtStart = true;
    }
    if (defId === 'chariot_stable') {
      this.hadStablesAtStart = true;
    }
  }

  public recordEnemyKilled(defId?: string): void {
    this.stats.enemiesSlain++;
    if (defId === 'shardana_warlord' || defId === 'rival_warlord') {
      this.warlordSlain = true;
      const isShardana = defId === 'shardana_warlord';
      EventBus.get().emit('advisor:message', {
        speaker: 'burna_khabir',
        text: isShardana
          ? 'The Shardana Fleet Warlord has fallen! His horned helmet rolls in the sand and his reavers scatter in terror!'
          : 'The Rival Warlord has fallen! His battered bronze chariot lies shattered and his desperate host scatters into the hills!',
        isAlert: false
      });
      EventBus.get().emit('fx:floating_text', {
        text: isShardana ? 'SHARDANA FLEET WARLORD DEFEATED!' : 'RIVAL WARLORD DEFEATED!',
        color: '#f59e0b',
        x: 28 * 48,
        y: 28 * 48 - 30
      });
    }
  }

  public recordFriendlyLost(): void {
    this.stats.friendlyCasualties++;
  }

  public recordUnitTrained(defId: string): void {
    const prev = this.unitsTrainedCount.get(defId) || 0;
    this.unitsTrainedCount.set(defId, prev + 1);

    for (const obj of this.objectives) {
      if (obj.isCompleted) continue;
      if (
        (obj.type === 'train_units' && obj.targetId === defId) ||
        (defId === 'iron_phalangite' && (obj.id === 'train_phalangites' || obj.id === 'form_iron_phalanx')) ||
        (defId === 'composite_bowman' && obj.id === 'train_bowmen') ||
        (defId === 'highland_skirmisher' && obj.id === 'train_skirmishers') ||
        (defId === 'war_chariot' && obj.id === 'train_chariots') ||
        (defId === 'black_blade_warrior' && obj.id === 'train_black_blades') ||
        (defId === 'iron_champion' && obj.id === 'train_iron_champions')
      ) {
        const trained = this.unitsTrainedCount.get(defId) || 0;
        obj.currentAmount = Math.max(obj.currentAmount || 0, trained);
        if (obj.currentAmount >= (obj.targetAmount || 1)) {
          this.completeObjective(obj);
        }
      }
    }
    EventBus.get().emit('objectives:updated', this.objectives);
  }

  public getTrainedCount(defId: string): number {
    return this.unitsTrainedCount.get(defId) || 0;
  }

  public update(
    dt: number,
    buildings: BuildingEntity[],
    units: UnitEntity[],
    economy: EconomySystem,
    tactical: TacticalDirector
  ): void {
    if (this.isGameOver) return;

    this.stats.elapsedSeconds += dt;
    const resources = economy.resources;
    this.stats.tinHarvested = Math.max(this.stats.tinHarvested, Math.floor(resources.tin));

    // 1. Check Defeat: Loss of Acropolis / Primary Stronghold
    const playerAcropolis = buildings.find(b => b.owner === 'player' && b.defId === 'acropolis');
    if (!playerAcropolis || playerAcropolis.hp <= 0) {
      const defendObj = this.objectives.find(o => o.id === 'defend_megaron' || o.id === 'keep_acropolis_alive' || (o.type === 'protect_entity' && o.targetId === 'acropolis'));
      if (defendObj) {
        defendObj.isFailed = true;
      }
      const strongholdName = playerAcropolis?.customName || defendObj?.description || 'The Megaron Acropolis Stronghold';
      this.triggerDefeat(`${strongholdName} has been destroyed! The central sanctuary has fallen to the enemy.`);
      return;
    }

    // 2. Check Protect-Entity Objectives (primary & secondary)
    const foundryObj = this.objectives.find(o => o.id === 'keep_foundry_alive');
    if (foundryObj && !foundryObj.isFailed) {
      const playerFoundry = buildings.find(b => b.owner === 'player' && b.defId === 'bronze_foundry');
      if (playerFoundry && playerFoundry.hp > 0) {
        this.hadFoundryAtStart = true;
        foundryObj.currentAmount = 1;
      } else if (this.hadFoundryAtStart) {
        foundryObj.isFailed = true;
        EventBus.get().emit('advisor:message', {
          speaker: 'tarkhunta',
          text: 'Disaster! The Bronze Foundry has been reduced to ashes! Our casting molds are lost!',
          isAlert: true
        });
        if (foundryObj.isPrimary) {
          this.triggerDefeat('The Bronze Foundry has been reduced to ashes! Without casting molds, our people cannot forge weapons to survive the sea invasion.');
          return;
        }
      }
    }

    const barracksObj = this.objectives.find(o => o.id === 'keep_barracks_alive');
    if (barracksObj && !barracksObj.isFailed) {
      const playerBarracks = buildings.find(b => b.owner === 'player' && b.defId === 'barracks');
      if (playerBarracks && playerBarracks.hp > 0) {
        this.hadBarracksAtStart = true;
        barracksObj.currentAmount = 1;
      } else if (this.hadBarracksAtStart) {
        barracksObj.isFailed = true;
        EventBus.get().emit('advisor:message', {
          speaker: 'tarkhunta',
          text: 'The Militia Barracks has been razed! Our arms training is broken!',
          isAlert: true
        });
        if (barracksObj.isPrimary) {
          this.triggerDefeat('The Militia Barracks has been razed! Our arms training is broken.');
          return;
        }
      }
    }

    const stablesObj = this.objectives.find(o => o.id === 'keep_stables_alive');
    if (stablesObj && !stablesObj.isFailed) {
      const playerStables = buildings.find(b => b.owner === 'player' && b.defId === 'chariot_stable');
      if (playerStables && playerStables.hp > 0) {
        this.hadStablesAtStart = true;
        stablesObj.currentAmount = 1;
      } else if (this.hadStablesAtStart) {
        stablesObj.isFailed = true;
        EventBus.get().emit('advisor:message', {
          speaker: 'zalpa',
          text: 'Disaster! The War Chariot Stables have been razed by the raiders! Our chariot breeding is broken!',
          isAlert: true
        });
        if (stablesObj.isPrimary) {
          this.triggerDefeat('The War Chariot Stables have been razed by the raiders! Our chariot breeding is broken.');
          return;
        }
      }
    }

    // Secondary Objective: L'Imboscata nei Boschi (Destroy forward raider outpost)
    const ambushObj = this.objectives.find(o => o.id === 'destroy_forest_ambush');
    if (ambushObj && !ambushObj.isCompleted && !ambushObj.isFailed) {
      const hostileOutposts = buildings.filter(b => b.owner === 'sea_peoples' && b.hp > 0);
      if (this.hadAmbushCampAtStart && hostileOutposts.length === 0) {
        ambushObj.isCompleted = true;
        ambushObj.currentAmount = 1;
        EventBus.get().emit('audio:objective_complete');
        EventBus.get().emit('advisor:message', {
          speaker: 'zalpa',
          text: 'The cedar ambush is crushed! The Shardana forward tower is smashed and we have seized their plundered timber and grain!',
          isAlert: false
        });
        EventBus.get().emit('fx:floating_text', {
          text: '+200 TIMBER, +150 GRAIN (AMBUSH CAMP SACKED)!',
          color: '#f59e0b',
          x: 44 * 48,
          y: 10 * 48 - 20
        });
        economy.resources.timber = (economy.resources.timber || 0) + 200;
        economy.resources.grain = (economy.resources.grain || 0) + 150;
        EventBus.get().emit('economy:changed', economy.resources);
      } else if (this.stats.elapsedSeconds >= (ambushObj.targetAmount || 480)) {
        ambushObj.isFailed = true;
        EventBus.get().emit('advisor:message', {
          speaker: 'burna_khabir',
          text: 'The raiders in the cedar woods have slipped past our scouts and torched the high passes! The ambush camp was not eliminated in time.',
          isAlert: true
        });
      }
    }

    // 3. Evaluate each objective
    let allPrimariesDone = true;

    for (const obj of this.objectives) {
      if (obj.isCompleted) continue;

      if (obj.id === 'build_watchtower') {
        const towers = buildings.filter(b => b.owner === 'player' && b.defId === 'watchtower' && b.buildProgress >= 1.0);
        obj.currentAmount = towers.length;
        if (towers.length >= (obj.targetAmount || 1)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'build_signal_beacon' || (obj.type === 'build_building' && obj.targetId === 'signal_beacon')) {
        const beacons = buildings.filter(b => b.owner === 'player' && b.defId === 'signal_beacon' && b.buildProgress >= 1.0);
        obj.currentAmount = beacons.length;
        if (beacons.length >= (obj.targetAmount || 1)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'train_bowmen' || (obj.type === 'train_units' && obj.targetId === 'composite_bowman')) {
        const bowmen = units.filter(u => u.owner === 'player' && u.defId === 'composite_bowman').length;
        const trained = this.getTrainedCount('composite_bowman');
        obj.currentAmount = Math.max(obj.currentAmount || 0, bowmen, trained);
        if (obj.currentAmount >= (obj.targetAmount || 3)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'train_skirmishers' || (obj.type === 'train_units' && obj.targetId === 'highland_skirmisher')) {
        const skirmishers = units.filter(u => u.owner === 'player' && u.defId === 'highland_skirmisher').length;
        const trained = this.getTrainedCount('highland_skirmisher');
        obj.currentAmount = Math.max(obj.currentAmount || 0, skirmishers, trained);
        if (obj.currentAmount >= (obj.targetAmount || 4)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'train_chariots' || (obj.type === 'train_units' && obj.targetId === 'war_chariot')) {
        const chariots = units.filter(u => u.owner === 'player' && u.defId === 'war_chariot').length;
        const trained = this.getTrainedCount('war_chariot');
        obj.currentAmount = Math.max(obj.currentAmount || 0, chariots, trained);
        if (obj.currentAmount >= (obj.targetAmount || 2)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'train_black_blades' || (obj.type === 'train_units' && obj.targetId === 'black_blade_warrior')) {
        const warriors = units.filter(u => u.owner === 'player' && u.defId === 'black_blade_warrior').length;
        const trained = this.getTrainedCount('black_blade_warrior');
        obj.currentAmount = Math.max(obj.currentAmount || 0, warriors, trained);
        if (obj.currentAmount >= (obj.targetAmount || 4)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'build_bloomery' || (obj.type === 'build_building' && obj.targetId === 'primitive_bloomery')) {
        const bloomeries = buildings.filter(b => b.owner === 'player' && b.defId === 'primitive_bloomery' && b.buildProgress >= 1.0);
        obj.currentAmount = bloomeries.length;
        if (bloomeries.length >= (obj.targetAmount || 1)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'build_armory' || (obj.type === 'build_building' && obj.targetId === 'peoples_armory')) {
        const armories = buildings.filter(b => b.owner === 'player' && b.defId === 'peoples_armory' && b.buildProgress >= 1.0);
        obj.currentAmount = armories.length;
        if (armories.length >= (obj.targetAmount || 1)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'build_bastion' || (obj.type === 'build_building' && obj.targetId === 'iron_bastion')) {
        const bastions = buildings.filter(b => b.owner === 'player' && b.defId === 'iron_bastion' && b.buildProgress >= 1.0);
        obj.currentAmount = bastions.length;
        if (bastions.length >= (obj.targetAmount || 1)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'train_iron_champions' || (obj.type === 'train_units' && obj.targetId === 'iron_champion')) {
        const champions = units.filter(u => u.owner === 'player' && u.defId === 'iron_champion').length;
        const trained = this.getTrainedCount('iron_champion');
        obj.currentAmount = Math.max(obj.currentAmount || 0, champions, trained);
        if (obj.currentAmount >= (obj.targetAmount || 4)) {
          this.completeObjective(obj);
        } else if (obj.isPrimary) {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'train_phalangites' || obj.id === 'form_iron_phalanx' || (obj.type === 'train_units' && obj.targetId === 'iron_phalangite')) {
        const phalangites = units.filter(u => u.owner === 'player' && u.defId === 'iron_phalangite').length;
        const trained = this.getTrainedCount('iron_phalangite');
        obj.currentAmount = Math.max(obj.currentAmount || 0, phalangites, trained);
        if (obj.currentAmount >= (obj.targetAmount || 6)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'gather_timber' || (obj.type === 'gather_resource' && obj.targetId === 'timber')) {
        obj.currentAmount = Math.floor(resources.timber);
        if (resources.timber >= (obj.targetAmount || 350)) {
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'gather_iron' || (obj.type === 'gather_resource' && obj.targetId === 'iron')) {
        obj.currentAmount = Math.floor(resources.iron);
        if (resources.iron >= (obj.targetAmount || 250)) {
          this.completeObjective(obj);
        } else if (obj.isPrimary) {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'liberate_granaries' || (obj.type === 'gather_resource' && obj.targetId === 'grain')) {
        obj.currentAmount = Math.floor(resources.grain);
        if (resources.grain >= (obj.targetAmount || 500)) {
          this.completeObjective(obj);
        } else if (obj.isPrimary) {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'gather_tin' || obj.id === 'gather_cargo' || obj.type === 'gather_resource') {
        const totalTin = Math.max(Math.floor(resources.tin), this.stats.tinHarvested);
        obj.currentAmount = totalTin;
        if (totalTin >= (obj.targetAmount || 200)) {
          this.completeObjective(obj);
        } else if (obj.isPrimary) {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'survive_sea_peoples' || obj.id === 'survive_siege' || obj.id === 'survive_assault') {
        const targetWaves = obj.targetAmount || tactical.getTotalWavesCount() || this.totalWaves || 1;
        const repelled = tactical.getRepelledWavesCount();
        const hostileUnits = units.filter(u => u.owner !== 'player' && u.owner !== 'neutral' && u.hp > 0).length;
        obj.currentAmount = repelled;

        // Objective completes when all designated assault waves have been completely repelled,
        // or if warlord is slain and there are no remaining hostile units/waves
        if (repelled >= targetWaves || (this.warlordSlain && hostileUnits === 0 && tactical.getRemainingWavesCount() === 0)) {
          obj.currentAmount = targetWaves;
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'slay_warlord' || (obj.type === 'destroy_entity' && (obj.targetId === 'shardana_warlord' || obj.targetId === 'rival_warlord'))) {
        if (this.warlordSlain) {
          obj.currentAmount = 1;
          this.completeObjective(obj);
        } else {
          allPrimariesDone = false;
        }
      } else if (obj.id === 'defend_megaron' || (obj.id === 'keep_acropolis_alive') || (obj.type === 'protect_entity' && obj.targetId === 'acropolis')) {
        const acropolis = buildings.find(b => b.owner === 'player' && b.defId === 'acropolis' && b.hp > 0);
        if (acropolis) {
          obj.currentAmount = 1;
          // Primary victory check will seal this once all other primaries (waves & warlord) are completed
        } else {
          obj.isFailed = true;
          allPrimariesDone = false;
        }
      } else if (obj.id === 'destroy_war_camps' || (obj.type === 'destroy_entity' && obj.targetId === 'sea_camp')) {
        const remainingHostileBldgs = buildings.filter(
          b => b.owner === 'sea_peoples' && (b.defId === 'sea_camp' || b.defId === 'barracks') && b.hp > 0
        ).length;
        const targetReq = obj.targetAmount || 1;
        if (remainingHostileBldgs === 0) {
          obj.currentAmount = targetReq;
          if (!obj.isCompleted) {
            this.completeObjective(obj);
            EventBus.get().emit('tactical:trigger_final_wave');
          }
        } else {
          obj.currentAmount = 0;
          if (obj.isPrimary) {
            allPrimariesDone = false;
          }
        }
      } else if (obj.id === 'preserve_watchtowers') {
        const survivingTowers = buildings.filter(b => b.owner === 'player' && (b.defId === 'watchtower' || b.defId === 'signal_beacon') && b.hp > 0).length;
        obj.currentAmount = survivingTowers;
        if (survivingTowers < (obj.targetAmount || 2)) {
          obj.isFailed = true;
        }
      }
    }

    // Emit live HUD tracking state
    EventBus.get().emit('objectives:updated', this.objectives);

    // 4. Check Defeat on Primary Failure
    const failedPrimary = this.objectives.find(o => o.isPrimary && o.isFailed);
    if (failedPrimary) {
      this.triggerDefeat(`Critical Mandate Failed: ${failedPrimary.description}`);
      return;
    }

    // 5. Check Victory Condition (strictly requires EVERY primary objective to succeed and NONE failed)
    const primaryObjectives = this.objectives.filter(o => o.isPrimary);
    const allPrimariesSatisfied =
      allPrimariesDone &&
      primaryObjectives.length > 0 &&
      primaryObjectives.every(o => {
        if (o.isFailed) return false;
        if (o.isCompleted) return true;
        return (
          o.type === 'protect_entity' ||
          o.id === 'defend_megaron' ||
          o.id === 'keep_acropolis_alive' ||
          o.id === 'keep_foundry_alive' ||
          o.id === 'keep_barracks_alive' ||
          o.id === 'keep_stables_alive'
        );
      });

    if (allPrimariesSatisfied) {
      const defendPrimaryObj = this.objectives.find(o => (o.id === 'defend_megaron' || (o.type === 'protect_entity' && o.targetId === 'acropolis')) && o.isPrimary);
      if (defendPrimaryObj && !defendPrimaryObj.isFailed) {
        defendPrimaryObj.isCompleted = true;
      }
      if (foundryObj && !foundryObj.isFailed) {
        foundryObj.isCompleted = true;
      }
      if (barracksObj && !barracksObj.isFailed) {
        barracksObj.isCompleted = true;
      }
      if (stablesObj && !stablesObj.isFailed && this.hadStablesAtStart) {
        stablesObj.isCompleted = true;
      }
      this.triggerVictory();
    }
  }

  private completeObjective(obj: ObjectiveProgress): void {
    obj.isCompleted = true;
    EventBus.get().emit('audio:objective_complete');
    EventBus.get().emit('advisor:message', {
      speaker: 'burna_khabir',
      text: `Objective Accomplished: ${obj.description}`,
      isAlert: false
    });
  }

  private triggerVictory(): void {
    this.isGameOver = true;
    EventBus.get().emit('audio:victory');
    EventBus.get().emit('scenario:victory', {
      stats: this.stats,
      objectives: this.objectives
    });
  }

  private triggerDefeat(reason: string): void {
    this.isGameOver = true;
    EventBus.get().emit('audio:defeat');
    EventBus.get().emit('scenario:defeat', {
      reason,
      stats: this.stats,
      objectives: this.objectives
    });
  }

  public exportSnapshot(): ObjectiveManagerSnapshot {
    return {
      objectives: this.objectives.map(o => ({ ...o })),
      stats: { ...this.stats },
      isGameOver: this.isGameOver,
      hadFoundryAtStart: this.hadFoundryAtStart,
      hadBarracksAtStart: this.hadBarracksAtStart,
      hadStablesAtStart: this.hadStablesAtStart,
      hadAmbushCampAtStart: this.hadAmbushCampAtStart,
      warlordSlain: this.warlordSlain,
      totalWaves: this.totalWaves,
      unitsTrainedCount: Array.from(this.unitsTrainedCount.entries())
    };
  }

  public restoreSnapshot(snap: ObjectiveManagerSnapshot): void {
    this.objectives = (snap.objectives || []).map(o => ({ ...o }));
    this.stats = {
      elapsedSeconds: snap.stats?.elapsedSeconds ?? 0,
      tinHarvested: snap.stats?.tinHarvested ?? 0,
      enemiesSlain: snap.stats?.enemiesSlain ?? 0,
      friendlyCasualties: snap.stats?.friendlyCasualties ?? 0,
      buildingsErected: snap.stats?.buildingsErected ?? 0
    };
    this.isGameOver = Boolean(snap.isGameOver);
    this.hadFoundryAtStart = Boolean(snap.hadFoundryAtStart);
    this.hadBarracksAtStart = Boolean(snap.hadBarracksAtStart);
    this.hadStablesAtStart = Boolean(snap.hadStablesAtStart);
    this.hadAmbushCampAtStart = Boolean(snap.hadAmbushCampAtStart);
    this.warlordSlain = Boolean(snap.warlordSlain);
    this.totalWaves = snap.totalWaves ?? this.totalWaves;

    this.unitsTrainedCount.clear();
    if (Array.isArray(snap.unitsTrainedCount)) {
      for (const [defId, count] of snap.unitsTrainedCount) {
        this.unitsTrainedCount.set(defId, count);
      }
    }

    EventBus.get().emit('objectives:updated', this.objectives);
  }
}
