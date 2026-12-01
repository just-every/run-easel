import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

export async function verificationPlan() {
 const plan = JSON.parse(await readFile(new URL('../verification.json', import.meta.url), 'utf8'));
 const validCommands = commands => Array.isArray(commands) && commands.length && commands.every(command => typeof command === 'string' && command.trim());
 const names = new Set();
 for (const tier of ['push', 'nightly']) {
  if (!Array.isArray(plan[tier])) throw Error(`Missing verification tier: ${tier}`);
  for (const shard of plan[tier]) {
   if (!/^[a-z][a-z0-9-]*$/.test(shard.name) || names.has(shard.name)) throw Error(`Invalid or duplicate shard: ${shard.name}`);
   if (typeof shard.browser !== 'boolean' || !validCommands(shard.commands)
    || (shard.focusedCommands !== undefined && !validCommands(shard.focusedCommands))) throw Error(`Incomplete shard: ${shard.name}`);
   names.add(shard.name);
  }
 }
 if (!plan.push.length || !plan.nightly.length || plan.push.length > 8 || plan.nightly.length > 8) throw Error('Expected one to eight shards in each verification tier');
 return plan;
}

export function run(command, env = process.env) {
 console.log(`> ${command}`);
 const result = spawnSync('/bin/bash', ['-euo', 'pipefail', '-c', command], { stdio: 'inherit', env });
 if (result.error) throw result.error;
 if (result.status !== 0) process.exit(result.status ?? 1);
}

export function runShard(shard, focused) {
 if (focused) for (const command of shard.focusedCommands ?? []) run(command);
 for (const command of shard.commands) run(command);
}

if (process.argv[1] === import.meta.filename) {
 const plan = await verificationPlan();
 const all = [...plan.push, ...plan.nightly];
 const selected = process.env.SEED_VERIFY_SHARD;
 // Verify CI has separate domain jobs. Standalone agent-door verification also runs its domain cases.
 const name = selected === 'agent-door-runtime' ? 'agent-door' : selected;
 const shards = name ? all.filter(shard => shard.name === name) : all;
 if (!shards.length) throw Error(`Unknown verification shard: ${selected}`);
 for (const shard of shards) runShard(shard, selected === shard.name);
}
