import React, { useEffect, useState } from 'react';
import { NightScene } from './NightScene';
import type { CodeLine, FileState, NightFile } from './night';

/** Example files with the change made in each: ' ' stays, '-' goes, '+' is new. */
const FILES: Array<[path: string, what: string, change: string[]]> = [
  ['lib/startup/validatePreconditions.ts', 'Use Number.parseInt', [' function readPort (s: string) {', '-  const n = parseInt(s, 10)', '+  const n = Number.parseInt(s, 10)', '   return n > 0 ? n : 3000', ' }']],
  ['payment.component.ts', 'Use optional chaining', [' save (card?: Card) {', '-  if (card && card.id) {', '+  if (card?.id) {', '     this.pay(card.id)', '   }']],
  ['routes/search.ts', 'Remove this unused import', [" import { products } from './data'", "-import { Op } from 'sequelize'", ' ', ' export function search () {', '   return products.find(match)']],
  ['lib/utils.ts', 'Remove this unused variable', [' export function trim (s: string) {', '-  const start = Date.now()', '   return s.trim()', ' }']],
  ['models/user.ts', 'Import this module once', ["-import { hash } from './keys'", "-import { hmac } from './keys'", "+import { hash, hmac } from './keys'", ' ', ' export class User extends Model {']],
  ['lib/insecurity.ts', 'Remove this unused variable', [' export function sign (user: User) {', '-  const unused = user.email', '   return jwt.sign(user, key)', ' }']],
  ['routes/basket.ts', 'Use includes instead of indexOf', [' const ids = basket.items', '-if (ids.indexOf(id) !== -1) {', '+if (ids.includes(id)) {', '   return basket', ' }']],
  ['server.ts', 'Remove this unused import', [" import express from 'express'", "-import path from 'path'", ' ', ' const app = express()', ' app.listen(port)']],
  ['lib/codingChallenges.ts', 'Use Number.isNaN', [' for (const line of lines) {', '-  if (isNaN(line)) {', '+  if (Number.isNaN(line)) {', '     continue', '   }']],
];
/** The one that fails twice and is left for a person. */
const HARD = 6;
/** The night starts half done, so every part of the picture has something in it. */
const START = 4;

const code = (change: string[]) => change.map((line): CodeLine => ({ kind: line[0] as CodeLine['kind'], text: line.slice(1) }));

/** What happens, one entry after the other: a file, its new state, its failed tries, and how long that is shown. */
const STEPS: Array<[file: number, state: FileState, tries: number, ms: number]> = FILES.flatMap((_, i): typeof STEPS => {
  if (i < START) return [];
  if (i !== HARD) return [[i, 'draft', 0, 9500]];
  return [[i, 'testing', 0, 4500], [i, 'testing', 1, 5500], [i, 'needs', 2, 5500]];
});

/** A night with example files that plays by itself, in under a minute. */
export const DemoNight: React.FC = () => {
  const [{ round, step }, setNow] = useState({ round: 0, step: 0 });
  const done = step === STEPS.length;

  useEffect(() => {
    const wait = done ? 14_000 : step === 0 ? 1500 : STEPS[step - 1][3];
    const timer = setTimeout(() => setNow(done ? { round: round + 1, step: 0 } : { round, step: step + 1 }), wait);
    return () => clearTimeout(timer);
  }, [round, step, done]);

  const files = FILES.map(([path, what, change], i): NightFile => {
    const [, state, tries] = STEPS.slice(0, step).filter(([file]) => file === i).pop() ?? [i, i < START ? 'draft' : 'waiting', 0];
    return { id: `${round}-${i}`, path, what, state, tries, code: code(change) };
  });
  return (
    <NightScene
      label="An example night. Files wait on the left. One after the other goes down to the server to be fixed, comes back up through the build, the tests and the SonarQube check, and becomes a draft pull request on the right."
      mode={done ? 'done' : 'run'}
      files={files}
      repositories={[]}
    />
  );
};
