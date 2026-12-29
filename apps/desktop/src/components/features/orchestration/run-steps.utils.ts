import type {
  OrchestrationRun,
  OrchestrationTask,
} from "#/../shared/orchestration";
import { durationText } from "#/components/shared/agents/facts.utils";

/**
 * How long the run has gone (FE-137): to now while it runs, else to when it
 * last changed (a paused run holds its clock, a settled one keeps its total).
 */
export function runTime(run: OrchestrationRun, now: number): string | null {
  const end =
    run.status === "active"
      ? now
      : (run.report?.finishedAt ?? 0) || run.updatedAt;
  return durationText(end - run.createdAt);
}

/** How long a worker ran (FE-137); null before it started. */
export function taskTime(
  task: OrchestrationTask,
  run: OrchestrationRun,
  now: number,
): string | null {
  if (!task.startedAt) return null;
  const end = task.endedAt ?? (run.status === "active" ? now : run.updatedAt);
  return durationText(end - task.startedAt);
}

/**
 * The run's tasks split into dependency waves, each in the run's order. The
 * first wave holds every task with no dependency; a later one, the tasks
 * whose dependencies all sit in earlier waves.
 *
 * NOTE: A dependency the run does not hold counts as met, and a cycle is cut
 * where it closes: main refuses both, so neither may hide a task here.
 */
export function taskWaves<
  Task extends { id: string; dependsOn: readonly string[] },
>(tasks: readonly Task[]): Task[][] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const waveOf = (task: Task): number => {
    const known = depth.get(task.id);
    if (known !== undefined) return known;
    if (visiting.has(task.id)) return 0;
    visiting.add(task.id);
    let wave = 0;
    for (const id of task.dependsOn) {
      const dependency = byId.get(id);
      if (dependency) wave = Math.max(wave, waveOf(dependency) + 1);
    }
    visiting.delete(task.id);
    depth.set(task.id, wave);
    return wave;
  };
  const waves: Task[][] = [];
  for (const task of tasks) {
    const wave = waveOf(task);
    const group = waves[wave] ?? [];
    group.push(task);
    waves[wave] = group;
  }
  // A cut cycle may leave a wave empty: `filter` skips the hole.
  return waves.filter((wave) => wave.length > 0);
}
