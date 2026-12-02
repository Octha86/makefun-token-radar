// Launch Radar — entry point (Node 22+, standard library only).
//
// Reads the sealed snapshot (/input/snapshot.json, or --input <file|dir>), prices every
// credible pre-token protocol with lib/model.ts, writes /output/board.json plus the
// dashboard's data.js, copies dashboard/ and screenshots/ across, and finishes with
// /output/dossier.json from the vendored make.fun library. Deterministic: the same
// snapshot always produces byte-identical output.
//
// Local run:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit/token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MODEL_VERSION, boardProblem, buildBoard, fitModels, lanes, liveComparators, parseSnapshot,
} from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

function flag(name: string, fallback: string): string {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && at + 1 < process.argv.length ? process.argv[at + 1]! : fallback;
}

const inputArg = flag('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`launch radar: no snapshot at ${inputFile} (pass --input <snapshot.json|dir>)\n`);
  process.exit(2);
}
const outDir = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const fitted = fitModels(snapshot);
const board = buildBoard(snapshot, fitted);
const problem = boardProblem(board, snapshot);
if (problem) {
  process.stderr.write(`launch radar: board would fail the gate: ${problem}\n`);
  process.exit(1);
}
const live = liveComparators(snapshot);
const watchCount = board.filter((r) => r.watchlist).length;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);

// Everything the static page needs, in one script: no fetch, no network.
const radar = {
  as_of: snapshot.as_of,
  source: snapshot.source,
  floor_usd: snapshot.floor_usd,
  model_version: MODEL_VERSION,
  validation: fitted.validation,
  lanes: lanes(snapshot, board.length),
  universe: snapshot.protocols.length,
  watchlist_size: snapshot.watchlist.length,
  board_size: board.length,
  watchlist_on_board: watchCount,
  early_size: board.length - watchCount,
  total_implied_usd: board.reduce((sum, r) => sum + r.implied_value_usd, 0),
  rows: board,
  live,
};
writeFileSync(join(outDir, 'data.js'), `window.RADAR=${JSON.stringify(radar)};\n`);

function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const names: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    names.push(name);
  }
  return names;
}

const dashFiles = copyDir(join(here, 'dashboard'), join(outDir, 'dashboard'));
const shots = copyDir(join(here, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`launch radar: screenshots/ holds ${shots.length}; hand in 3 (board, detail, filtered)\n`);
  process.exit(1);
}

// Dossier last: the scorer rebuilds it from /output and compares bytes.
writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, {
    text_max_bytes: 65_536,
    screenshots: { max: 4, max_bytes: 524_288 },
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

process.stdout.write(
  `launch radar: ${snapshot.protocols.length} protocols in snapshot, ${board.length} pre-token rows ranked ` +
    `(${watchCount} watchlist + ${board.length - watchCount} beyond it), ${live.length} live comparators set aside\n` +
    `launch radar: top of board ${board[0]!.name} at $${board[0]!.implied_value_usd.toLocaleString('en-US')} implied ` +
    `(launch $${board[0]!.launch_value_usd.toLocaleString('en-US')} x odds ${board[0]!.token_odds})\n` +
    `launch radar: held-out value fold-error x${fitted.validation.value_fold_error} vs flat x${fitted.validation.value_flat_fold_error}; ` +
    `odds Brier ${fitted.validation.odds_brier} vs base ${fitted.validation.odds_base_brier}\n` +
    `launch radar: wrote board.json, data.js, dashboard (${dashFiles.length} files), screenshots (${shots.length}) and dossier.json to ${outDir}\n`,
);
