import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';
const {bindRejectedAttempt}=modules()('@/lib/projects/organization');

test('only bind rejected reviews to the same latest completed developer',()=>{
 const pkg=[{id:'p',manager_id:'owner',status:'review'}];
 const history=[{package_id:'p',attempt:2,mission_id:'new'},{package_id:'p',attempt:1,mission_id:'old'}];
 const jobs=['new','old'].flatMap(m=>['development','review'].map(role=>({id:m+role,mission_id:m,role,status:'completed'})));
 const cmd=Object.freeze({action:'evaluate_package',packageId:'p',accepted:false,assignmentId:'newreview',findings:['retain'],checks:[{assignmentId:'newreview'}]});
 const bind=(change={},owner='owner',rows=jobs,h=history)=>bindRejectedAttempt([{...cmd,...change}],owner,pkg,h,rows)[0];
 assert.deepEqual(bind(),{...cmd,assignmentId:'newdevelopment'});
 assert.equal(bind({assignmentId:undefined}).assignmentId,'newdevelopment');
 for(const change of [{accepted:true},{assignmentId:'oldreview'},{assignmentId:'unknown'},{packageId:'other'},{findings:[]}]){
  assert.deepEqual(bind(change),{...cmd,...change});
 }
 assert.deepEqual(bind({},'other'),cmd);
 assert.deepEqual(bind({},'owner',jobs.slice(1)),cmd);
 assert.deepEqual(bind({},'owner',jobs,[...history,history[0]]),cmd);
 assert.deepEqual(bind({},'owner',[...jobs,jobs[0]]),cmd);
});
