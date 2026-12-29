// Tests that exist when a project's work starts belong to nobody's candidate. New test files are free. A change of an existing
// one, or of what runs the tests, counts only with the independent reviewer's own decision about exactly this change: the
// trusted host lists the changes from git, the reviewer answers with their ids, and without the answer no review passes.
import {createHash} from 'node:crypto';

const HARNESS=/^(?:scripts\/(?:run-tests|test-reporter|project-[\w-]+|check-[\w-]+)\.mjs|(?:vitest|vite|playwright)\.config\.\w+|tsconfig[\w.-]*\.json)$/;
export const isTestFile=path=>/(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);
export const NATIVE_TEST_CHANGE_MARKER='TEST_CHANGE_APPROVED=';

// `git(...args)` answers with the output of one command in the candidate's repository; `base` is the commit the work started from.
// The id names the file and both of its contents, so that an approval never covers a later change.
export function testChangesOf(git,base,head){
 const entries=git('diff','--raw','--no-abbrev','--no-ext-diff','--no-textconv','--no-renames','-z',base,head,'--').split('\0'),changes=[];
 for(let i=0;i+1<entries.length;i+=2){
  const [,,before,after,status]=entries[i].trim().split(' '),path=entries[i+1];
  if(status==='A'||!isTestFile(path)&&!HARNESS.test(path))continue;
  changes.push({path,kind:status==='D'?'removed':'changed',id:createHash('sha256').update([path,before,after].join('\0')).digest('hex').slice(0,16)});
 }
 return changes;
}
const listed=changes=>changes.map(change=>' - '+change.id+' '+change.path+' ('+change.kind+')').join('\n');
export const testChangeQuestion=changes=>!changes.length?'':'\nTESTS THAT EXISTED BEFORE THIS WORK AND WERE CHANGED. The author of the work may not decide about them; you do. Compare each one with its earlier version. '+
 'Approve a change only when it leaves every earlier check in force, or when the approved request itself demands the different behaviour and the new test proves that behaviour in the path that users take. A test that was removed, loosened, or that now replaces the code it claims to prove is a defect. '+
 'For each change you approve, your final reply holds one line of its own: '+NATIVE_TEST_CHANGE_MARKER+'<id>. Without that line the work cannot pass.\n'+listed(changes);
export const testChangeFindings=changes=>'CHANGES_REQUESTED: tests that existed before this work were changed and the independent reviewer did not approve it. Restore each of them to its earlier version, and put additional checks into a new test file. Only a check that the approved request itself makes wrong may be changed.\n'+listed(changes);
export const approvedTestChanges=message=>[...message.matchAll(/^\W*TEST_CHANGE_APPROVED=([a-f0-9]{16})\b/gm)].map(match=>match[1]);
