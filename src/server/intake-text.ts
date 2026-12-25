import { domainToASCII } from "node:url";

/**
 * YL-088: two questions the forms ask about a typed text before anything is counted or stored.
 */

/** PostgreSQL stores every character but this one: with it the write fails, and an entry fault would look like a storage fault. */
export function isStorable(...texts: readonly string[]): boolean {
  return texts.every((text) => !text.includes("\u0000"));
}

/** The part before the @ as mail-google.ts can send it, and no dot at its ends or next to another one. */
const NAME = /^(?=.{1,64}$)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL = /^(?!-)[\p{L}\p{M}\p{N}-]{1,63}(?<!-)$/u;

/**
 * Can a mail to this address leave at all? Only for a request that is answered by mail: who mistypes the address hears it
 * at the form instead of waiting for a mail. The mail carries the domain in its ASCII form, which has its own limit of 63.
 */
export function canReceiveMail(address: string): boolean {
  if (address.length > 254) return false;
  const at = address.lastIndexOf("@");
  const domain = address.slice(at + 1);
  const labels = domain.split(".");
  return NAME.test(address.slice(0, Math.max(at, 0))) && labels.length > 1 && labels.every((label) => LABEL.test(label))
    && !/^\d*$|^.$/u.test(labels[labels.length - 1]) && domainToASCII(domain).split(".").every((label) => /^.{1,63}$/.test(label));
}
