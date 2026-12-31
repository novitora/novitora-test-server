// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Compares what happened with what a scenario expects. A word that is not known here is a mistake of the suite, never
// skipped: a check that nobody makes looks green.
import { kinds } from "../server/faults.mjs";
import { signMessage } from "../webhooks/sign.mjs";
import { CLIENTS, KEY } from "./one.mjs";

const list = (value) => (value === undefined ? [] : [value].flat());
const show = (value) => JSON.stringify(value)?.slice(0, 300) ?? "nothing";
/** A number, or [least, most]. */
const fits = (value, wanted) =>
  Array.isArray(wanted) ? value >= wanted[0] && value <= (wanted[1] ?? Number.POSITIVE_INFINITY) : value === wanted;

/** By the clock of the driver: how long its language takes to start is no business of the package. */
const timeOf = ({ answer, ms }) => answer?.ms ?? ms;

/** The part of an event that is the same at every run: no times, no ids, no port. */
const inWords = (event, runs) => {
  if (!runs.includes(event.run)) runs.push(event.run);
  const words = {
    run: () => `${event.tool} ${event.state}`,
    call: () => `${event.call} ${event.status ?? event.error}, tries: ${event.attempts}`,
    retry: () => `${event.call} ${event.reason}, try ${event.attempt} follows`,
    progress: () => `${event.what} ${event.bytes} of ${event.of}`,
    job: () => `${event.status}`,
  }[event.type];
  return `${runs.indexOf(event.run) + 1} ${event.type}: ${words ? words() : "nobody here knows this event"}`;
};

const outputsOf = (journal) => journal.jobs.flatMap((job) => job.outputs.map((file) => ({ ...file, job })));

const CHECKS = {
  ends: (wanted, { last }) =>
    (last.answer?.ends ?? "crash") === wanted ||
    `it ended with ${show(last.answer?.ends ?? last.signal ?? last.exit)}, and should with ${wanted}`,
  exit: (wanted, { last }) =>
    last.answer?.exit === undefined ||
    last.answer.exit === wanted ||
    `exit code ${last.answer.exit}, and should be ${wanted}`,
  /** The exit codes of all runs, for the clients that have some. */
  exits: (wanted, { runs }) => {
    // Whoever is ended by force has no exit code of their own.
    const codes = runs.map(({ answer, exit, isForced }, at) => (isForced ? wanted[at] : (answer?.exit ?? exit)));
    return (
      JSON.stringify(codes) === JSON.stringify(wanted) ||
      `the runs ended with ${codes.join(", ")}, and should with ${wanted.join(", ")}`
    );
  },
  /**
   * What a program that receives events has got, by path: {"/hook": ["job.failed password_required signed"]}. Signed is
   * what has the signature that the secret gives which the command has shown; late is what ended more than a day ago.
   */
  events: (wanted, { said, journal }) => {
    const secret = /whsec_[A-Za-z0-9+/]+=*/.exec(said)?.[0];
    if (!secret) return "no secret was shown, so nobody could check a signature";
    return Object.entries(wanted).flatMap(([to, events]) => {
      const got = journal.calls
        .filter(({ path }) => path === to)
        .map(({ body, headers }) => {
          const { type, timestamp, data } = JSON.parse(body);
          const [id, time] = [headers["webhook-id"], headers["webhook-timestamp"]];
          const isSigned = headers["webhook-signature"] === signMessage({ id, time, body, secrets: [secret] });
          const isLate = Number(time) - Date.parse(timestamp) / 1000 > 86_400;
          return [type, data.error?.code, isSigned && "signed", isLate && "late"].filter(Boolean).join(" ");
        });
      return show(got) === show(events) ? [] : [`${to} got ${show(got)}, and should get ${show(events)}`];
    });
  },
  /** The runs, counted from 0, that print JSON and nothing else. */
  json: (wanted, { runs }) =>
    wanted
      .filter((n) => {
        try {
          JSON.parse(runs[n].answer.said);
          return false;
        } catch {
          return true;
        }
      })
      .map((n) => `run ${n} printed no JSON: ${show(runs[n]?.answer?.said)}`),
  // The command line and the Action show no class, and say so by leaving it out.
  error: (wanted, { last }) =>
    last.answer?.exit !== undefined ||
    list(wanted).includes(last.answer?.error) ||
    `the error is ${show(last.answer?.error)}, and should be ${list(wanted).join(" or ")}: ${show(last.answer?.message)}`,
  is_ours: (wanted, { last }) =>
    last.answer?.exit !== undefined ||
    last.answer?.is_ours === wanted ||
    `whoever catches the errors of the library misses ${show(last.answer?.error)}`,
  code: (wanted, { last }) =>
    last.answer?.code === wanted || `the code is ${show(last.answer?.code)}, and should be ${wanted}`,
  status: (wanted, { last }) =>
    last.answer?.exit !== undefined ||
    last.answer?.status === wanted ||
    `the status is ${show(last.answer?.status)}, and should be ${wanted}`,
  job_status: (wanted, { last }) =>
    last.answer?.job_status === wanted || `the job is ${show(last.answer?.job_status)}, and should be ${wanted}`,
  has: (wanted, { last }) =>
    list(wanted)
      .filter(
        (name) => !last.answer?.[name] && !(last.answer?.exit !== undefined && ["repeat_key", "batch"].includes(name)),
      )
      .map((name) => `the answer has no ${name}: ${show(last.answer)}`),
  gives: (wanted, { last }) =>
    Object.entries(wanted)
      .filter(([name, value]) => JSON.stringify(last.answer?.[name]) !== JSON.stringify(value))
      .map(([name, value]) => `${name} is ${show(last.answer?.[name])}, and should be ${show(value)}`),
  says: (wanted, { said }) =>
    list(wanted)
      .filter((text) => !new RegExp(text, "i").test(said))
      .map((text) => `nothing says "${text}": ${said.slice(-400)}`),
  never_says: (wanted, { said }) =>
    list(wanted)
      .filter((text) => said.includes(text))
      .map((text) => `it says "${text}"`),
  starts: (wanted, { calls }) =>
    fits(calls("start").length + calls("start_batch").length, wanted) ||
    `${calls("start").length + calls("start_batch").length} starts were sent, and should be ${show(wanted)}`,
  repeat_keys: (wanted, { calls }) => {
    const keys = new Set([...calls("start"), ...calls("start_batch")].map(({ headers }) => headers["idempotency-key"]));
    return (
      (keys.size === wanted && !keys.has(undefined)) ||
      `the starts have ${keys.size} repeat keys${keys.has(undefined) ? ", and one has none" : ""}, and should have ${wanted}`
    );
  },
  jobs: (wanted, { journal }) =>
    fits(journal.jobs.length, wanted) || `${journal.jobs.length} jobs were made, and should be ${show(wanted)}`,
  /** How big the files are that the jobs read; and they are what lies on the disk, byte for byte. */
  sent: (wanted, { journal, files }) => {
    const all = journal.jobs.flatMap((job) => job.files);
    const here = new Set(Object.values(files).map(({ sha256 }) => sha256));
    const sizes = all.map(({ size }) => size);
    if (JSON.stringify(sizes) !== JSON.stringify(wanted))
      return `the jobs read files of ${sizes.join(", ") || "no"} bytes, and should read ${wanted.join(", ")}`;
    return all
      .filter(({ sha256 }) => !here.has(sha256))
      .map(({ name }) => `what the job read as ${name} is another file`);
  },
  jobs_paid: (wanted, { journal }) => {
    const paid = journal.jobs.filter(({ credits }) => credits > 0).length;
    return fits(paid, wanted) || `${paid} jobs were paid, and should be ${show(wanted)}`;
  },
  /** What all jobs cost together. */
  credits: (wanted, { journal }) => {
    const all = journal.jobs.reduce((sum, { credits }) => sum + credits, 0);
    return fits(all, wanted) || `${all} credits were paid, and should be ${show(wanted)}`;
  },
  calls: (wanted, { calls }) =>
    Object.entries(wanted)
      .filter(([kind, number]) => !fits(calls(kind).length, number))
      .map(([kind, number]) => `${calls(kind).length} calls of the kind ${kind}, and should be ${show(number)}`),
  all_calls: (wanted, { journal }) =>
    fits(journal.calls.length, wanted) || `${journal.calls.length} calls in all, and should be ${show(wanted)}`,
  /** {"start": [[900, 2000]]}: how long the client waited between the first and the second start. */
  pauses_ms: (wanted, { calls }) =>
    Object.entries(wanted).flatMap(([kind, ranges]) => {
      const at = calls(kind).map(({ at_ms }) => at_ms);
      return ranges
        .map((range, n) => [at[n + 1] - at[n], range, n])
        .filter(([pause, range]) => !(pause >= range[0] && pause <= range[1]))
        .map(
          ([pause, range, n]) =>
            `${pause} ms between ${kind} ${n + 1} and ${n + 2}, and should be ${range.join(" to ")}`,
        );
    }),
  /** {"start": {"user-agent": "^novitora-"}}: every call of a kind has such a header; null: none has it. */
  headers: (wanted, { calls }) =>
    Object.entries(wanted).flatMap(([kind, headers]) => {
      const all = calls(kind);
      if (!all.length) return [`no call of the kind ${kind} was made, so nobody saw its headers`];
      return all.flatMap((call) =>
        Object.entries(headers)
          .filter(([name, text]) =>
            text === null ? name in call.headers : !new RegExp(text).test(call.headers[name] ?? ""),
          )
          .map(
            ([name]) => `${call.method} ${call.path.split("?")[0]} has the header ${name}: ${show(call.headers[name])}`,
          ),
      );
    }),
  /** What the jobs were asked for: {"to": "pdf"}. */
  asks: (wanted, { journal }) =>
    Object.entries(wanted)
      .filter(
        ([name, value]) => !journal.jobs.some(({ asked }) => JSON.stringify(asked[name]) === JSON.stringify(value)),
      )
      .map(([name, value]) => `no job was asked for ${name} = ${show(value)}`),
  saved: (wanted, all) => SAVED[wanted]?.(all) ?? [`the suite does not know "saved": ${show(wanted)}`],
  /** The names that are there afterwards, beside those that were there before. */
  files: (wanted, { fresh }) => {
    const there = Object.keys(fresh).sort().join(", ");
    return (
      there === [...wanted].sort().join(", ") ||
      `the new files are ${there || "none"}, and should be ${wanted.join(", ") || "none"}`
    );
  },
  /** The files that a scenario began with are as they were. */
  sources: (_wanted, { files, given }) =>
    [...given]
      .filter((path) => files[path] && !files[path].link && !files[path].start.startsWith("novitora-test: "))
      .map((path) => `${path} was a source, and has been replaced`),
  differs_in_more_than_case: (_wanted, { files }) => {
    const names = Object.keys(files).map((path) => path.toLowerCase());
    return new Set(names).size === names.length || `two names differ only in case: ${Object.keys(files).join(", ")}`;
  },
  /** Nothing is written outside the folder in which the program runs. */
  outside: (_wanted, { outside }) => outside.length === 0 || `written outside of its folder: ${outside.join(", ")}`,
  calls_to: (wanted, { journal }) =>
    Object.entries(wanted).flatMap(([path, number]) => {
      const there = journal.calls.filter((call) => call.path.split("?")[0] === path).length;
      return there === number ? [] : [`${there} calls went to ${path}, and should be ${number}`];
    }),
  /** What the library said about its work, in this order. All clients that can say it say the same. */
  tells: (wanted, { last }) => {
    const runs = [];
    const got = (last.answer?.told ?? []).map((event) => inWords(event, runs));
    return JSON.stringify(got) === JSON.stringify(wanted)
      ? true
      : `it told ${got.length} things, and should tell ${wanted.length}:\n           ${got.join("\n           ")}`;
  },
  within_ms: (wanted, { ms }) => ms <= wanted || `it took ${ms} ms, and should take ${wanted} at most`,
  at_least_ms: (wanted, { ms }) => ms >= wanted || `it took ${ms} ms, and should take ${wanted} at least`,
  went_on: (wanted, { last }) =>
    last.answer?.exit !== undefined ||
    last.answer?.went_on === wanted ||
    `going on ended with ${show(last.answer?.went_on)}`,
  first_run: (wanted, all) => {
    const [first] = all.runs;
    return judgeParts(wanted, { ...all, last: first, said: first.said, ms: timeOf(first) }).map(
      (text) => `the first run: ${text}`,
    );
  },
};

const SAVED = {
  /** Every result of every job that succeeded, byte for byte, and nothing else. */
  whole: ({ journal, fresh, files }) => {
    const wanted = outputsOf(journal).filter(({ job, label }) => job.status === "succeeded" && !label);
    if (!wanted.length) return ["no job has a result"];
    const missing = wanted.filter(({ sha256 }) => !Object.values(files).some((file) => file.sha256 === sha256));
    const strange = Object.entries(fresh).filter(
      ([, file]) => !outputsOf(journal).some(({ sha256 }) => sha256 === file.sha256),
    );
    return [
      ...missing.map(
        ({ name, size }) =>
          `the result ${name} (${size} bytes) is not saved whole: ${show(Object.entries(fresh).map(([path, file]) => [path, file.size]))}`,
      ),
      ...strange.map(([path, { size }]) => `${path} (${size} bytes) is no result`),
    ];
  },
  zip: ({ fresh }) => {
    const all = Object.entries(fresh);
    return all.length === 1 && all[0][0].endsWith(".zip") && all[0][1].start.startsWith("PK")
      ? []
      : [`no ZIP is saved: ${show(Object.keys(fresh))}`];
  },
  /** Nothing new, not even a part of a file, and what was there is as it was. */
  nothing: ({ fresh }) => Object.entries(fresh).map(([path, { size }]) => `${path} (${size} bytes) is left behind`),
};

/** Their drivers write nothing of their own beside the answer. The command and the Action also talk to people there. */
const LIBRARIES = ["node", "python", "asyncio"];
const LINE_OF_THE_LOG = /\bnovitora\b.*\brun=|\b(DEBUG|INFO|WARNING|ERROR|CRITICAL):novitora\b/i;
/** Only there when the log is on. A warning comes in any case. */
const LINE_ABOUT_WORK = /\bnovitora\b.*\brun=/i;
/** Without the page that a warning names, and without the place in a program that a line of a stack names. */
const withoutHarmless = (line) =>
  line
    .replace(/https:\/\/novitora\.com\/docs\/[\w/.#-]*/g, "")
    .replace(/^(\s+at\s.*)\bfile:\/\/\/[^\s)"]+:\d+:\d+/, "$1");
/** Everything that a library writes, unless the scenario switches on the log of others as well. */
const linesOfTheLog = ({ client, scenario }, { err = "" }) => {
  const isAll = LIBRARIES.includes(client) && !scenario.run?.log;
  return err.split("\n").filter((line) => line && (isAll || LINE_OF_THE_LOG.test(line)));
};

/** What stands in the events or in the log, and never may: a key, a link or a part of one, the name of a file. */
const toldSecrets = (all) => {
  const { runs, given, before, files, journal, scenario } = all;
  const told = runs
    .flatMap((one) => [...linesOfTheLog(all, one).map(withoutHarmless), JSON.stringify(one.answer?.told ?? [])])
    .join("\n");
  const outputs = outputsOf(journal).map(({ name }) => name);
  const paths = [...given, ...Object.keys(before), ...Object.keys(files), ...outputs, scenario.run?.save_to ?? ""];
  const names = paths.map((path) => path.split(/[\\/]/).at(-1));
  const links = journal.calls
    .filter(({ kind }) => ["upload", "download"].includes(kind))
    .flatMap(({ path }) => path.split(/[/?&=]/).filter((part) => part.length >= 16));
  return [...new Set([KEY, "nvt_", "whsec_", "://", "token=", ...names, ...links])].filter(
    (text) => text && (told.includes(text) || told.includes(JSON.stringify(text).slice(1, -1))),
  );
};

/** With `--told` a library that made a call has said so, to the function and in the log. Else the search above proves nothing. */
const saidNothing = ({ client, runs, journal }) => {
  const isMute = !runs.some(({ answer }) => answer) || !journal.calls.some(({ path }) => path.startsWith("/v1/"));
  if (!LIBRARIES.includes(client) || isMute) return [];
  const isInTheLog = runs.some(({ err = "" }) => LINE_ABOUT_WORK.test(err));
  return [
    ...(runs.some(({ answer }) => answer?.told?.length) ? [] : ["the function heard nothing"]),
    ...(isInTheLog ? [] : ["the log has no line"]),
  ];
};

const judgeParts = (expect, all) =>
  Object.entries(expect).flatMap(([name, wanted]) => {
    const check = CHECKS[name];
    if (!check) return [`the suite does not know "${name}"`];
    const said = check(wanted, all);
    return said === true ? [] : [said].flat();
  });

/** Whether something is red for its time alone. On a busy computer that says nothing yet. */
export const isOnlySlow = (wrong) =>
  wrong.length > 0 &&
  wrong.every((text) => {
    const [, took, most] = /^(?:it took )?(\d+) ms.*?(\d+)(?: at most)?$/.exec(text) ?? [];
    return Number(took) > Number(most);
  });

/** Everything that is wrong, in words; an empty list is green. */
export const judge = (expect, { client, runs, journal, files, given, before, scenario, outside, told }) => {
  const { but = {}, ...usual } = expect;
  for (const name of Object.keys(but)) if (!CLIENTS[name]) return [`"but" names ${name}, and there is no such client`];
  const expected = { ...usual, ...but[client] };
  const last = runs.at(-1);
  const said = runs.map((one) => one.said).join("\n");
  const fresh = Object.fromEntries(
    Object.entries(files).filter(
      ([path, file]) => !given.has(path) && !(path in before && file.start === before[path].slice(0, 200)),
    ),
  );
  const calls = (kind) => {
    if (!kinds.includes(kind)) throw new Error(`There is no kind of call "${kind}". There are: ${kinds.join(", ")}.`);
    return kind === "any" ? journal.calls : journal.calls.filter((call) => call.kind === kind);
  };
  const all = { given, outside, client, runs, last, said, journal, files, fresh, calls, ms: timeOf(last) };
  const wrong = judgeParts(expected, all);
  // What holds for every scenario, whatever it is about.
  if (said.includes(KEY) && !scenario.shows_key) wrong.push("the key is shown");
  for (const secret of toldSecrets({ client, runs, given, before, files, journal, scenario }))
    wrong.push(`what the library told of its work has ${show(secret)} in it`);
  if (told) wrong.push(...saidNothing({ client, runs, journal }));
  if (!last.answer && !last.isForced && expected.ends !== "crash")
    wrong.push(`the driver gave no answer: ${last.said.slice(-500)}`);
  if (!scenario.stop)
    for (const path of Object.keys(files)) if (/\.part$|\.novitora-/.test(path)) wrong.push(`${path} is left behind`);
  for (const [path, text] of Object.entries(before))
    if (expected.saved !== "whole" && files[path]?.start !== text.slice(0, 200))
      wrong.push(`${path} was there before, and is not what it was`);
  return [...new Set(wrong)];
};
