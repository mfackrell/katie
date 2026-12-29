import {canonical} from './contract';
import {rpc} from '@/lib/missions/store';
import type {ManagementRow} from './management-context';

/** Propagate an already approved scope to the existing appointed developer.
 * No appointment, package design, resource increase or reviewer write grant. */
export async function initialDevelopmentScopeCommand(project:ManagementRow,managerMissionId:string,principalId:string){
 if(project.phase!=='development'||typeof project.id!=='string'||typeof project.approved_hash!=='string'
  ||project.approved_hash!==project.approval_hash)return null;
 const spec=project.spec as ManagementRow|null;
 if(!spec||!Array.isArray(spec.allowedPaths)||!spec.allowedPaths.length||!spec.allowedPaths.every(p=>typeof p==='string')
  ||!Array.isArray(spec.milestones)||!spec.milestones.length||project.milestone_index!==0
  ||canonical((spec.milestones.at(-1) as ManagementRow).contract)!==canonical(spec.finalContract))return null;
 const proof=await rpc<{projectId:string;managerMissionId:string;principalId:string;workerId:string;scopeHash:string;paths:string[]}|null>(
  'project_org_initial_development_scope',{p_project:project.id,p_manager:managerMissionId});
 if(!proof)return null;
 if(proof.projectId!==project.id||proof.managerMissionId!==managerMissionId||proof.principalId!==principalId
  ||proof.scopeHash!==project.approved_hash||typeof proof.workerId!=='string'||!/^[0-9a-f-]{36}$/i.test(proof.workerId)
  ||!Array.isArray(proof.paths)||canonical(proof.paths)!==canonical(spec.allowedPaths))
  throw Error('Established development scope proof changed');
 return {action:'grant_scope',nodeId:proof.workerId,paths:[...proof.paths]};
}
