// What mission_selection_assignments answers inside one mission: the assignments that share the model of this one.
export const selectionAssignments = (jobs, id) => {
  const job = jobs.find(j => j.id === id), writes = j => ['compose', 'revise'].includes(j.role);
  return job ? jobs.filter(j => j.id === id || j.mission_id === job.mission_id && (writes(job) && writes(j) || job.role === 'review' && j.role === 'review')).map(j => j.id) : [id];
};
