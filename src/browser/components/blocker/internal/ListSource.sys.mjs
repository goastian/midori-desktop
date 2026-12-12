/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const STANDARD_LIST_FORMAT = 0;
export const HOSTS_LIST_FORMAT = 1;

const LIST_HEADER_LIMIT = 16 * 1024;
const HOUR_MS = 60 * 60 * 1000;
const MAX_EXPIRES_HOURS = 14 * 24;
const ADBLOCK_HEADER = /^\[Adblock(?: Plus)?(?:\s|\])/i;
const HASH_COMMENT = /^#(?![#@$?%^])/;
const HOSTS_ADDRESS = String.raw`(?:(?:\d{1,3}\.){3}\d{1,3}|[\da-f]*:[\da-f:.]*)`;
const HOSTS_ADDRESS_PREFIX = new RegExp(`^${HOSTS_ADDRESS}[ \t]+`, "i");
const HOSTNAME = /^[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*$/u;
const IP_LITERAL = /^(?:\d+\.){3}\d+$/;
const HOSTS_ALIASES = new RegExp(
  `^[ \t]*${HOSTS_ADDRESS}[ \t]+([^\\s#]+(?:[ \t]+[^\\s#]+)+)`,
  "gim"
);

function sampleLines(text) {
  if (text.length <= LIST_HEADER_LIMIT) {
    return text.split("\n");
  }
  const end = text.lastIndexOf("\n", LIST_HEADER_LIMIT - 1);
  return end < 0 ? [] : text.slice(0, end).split("\n");
}

function hostsOnLine(line) {
  const address = HOSTS_ADDRESS_PREFIX.exec(line);
  const comment = address ? "#" : /[ \t]+#/;
  const hosts = line
    .slice(address?.[0].length ?? 0)
    .split(comment, 1)[0]
    .trim()
    .split(/[ \t]+/);

  if (
    (!address && (hosts.length > 1 || !hosts[0].includes("."))) ||
    hosts.some(host => !HOSTNAME.test(host) || IP_LITERAL.test(host))
  ) {
    return null;
  }
  return hosts;
}

export function detectListFormat(text) {
  let foundHosts = false;
  for (const rawLine of sampleLines(text)) {
    const line = rawLine.trim();
    if (line.startsWith("!#")) {
      return STANDARD_LIST_FORMAT;
    }
    if (!line || isListComment(line)) {
      continue;
    }
    if (!hostsOnLine(line)) {
      return STANDARD_LIST_FORMAT;
    }
    foundHosts = true;
  }
  return foundHosts ? HOSTS_LIST_FORMAT : STANDARD_LIST_FORMAT;
}

export function isListComment(line) {
  return line.startsWith("!") || HASH_COMMENT.test(line);
}

export function hasHostsRule(line) {
  return hostsOnLine(line)?.some(host => host.includes(".")) ?? false;
}

export function expandHostsAliases(text) {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  return source.replace(HOSTS_ALIASES, (_, hosts) =>
    hosts.split(/[ \t]+/).join("\n")
  );
}

export function getListHomepage(value) {
  if (typeof value !== "string" || !value) {
    return "";
  }
  try {
    const url = new URL(value);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    ) {
      return url.href;
    }
  } catch (_) {}
  return "";
}

export function readListMetadata(text) {
  const metadata = {};
  for (const rawLine of sampleLines(text)) {
    const line = rawLine.trim();
    if (!line || ADBLOCK_HEADER.test(line)) {
      continue;
    }
    if (!isListComment(line)) {
      break;
    }
    const header = /^[!#]\s*(title|homepage|expires):\s*(.+)$/i.exec(line);
    if (!header) {
      continue;
    }
    const [, key, value] = header;
    switch (key.toLowerCase()) {
      case "title":
        metadata.title ??= value.slice(0, 256);
        break;
      case "homepage": {
        const homepage = getListHomepage(value);
        if (homepage) {
          metadata.homepage ??= homepage;
        }
        break;
      }
      case "expires": {
        const interval = /^(\d+)\s+(hour|day)s?\b/i.exec(value);
        if (interval) {
          const hours =
            Number(interval[1]) *
            (interval[2].toLowerCase() === "day" ? 24 : 1);
          if (hours >= 1 && hours <= MAX_EXPIRES_HOURS) {
            metadata.expiresMs ??= hours * HOUR_MS;
          }
        }
        break;
      }
    }
  }
  return metadata;
}
