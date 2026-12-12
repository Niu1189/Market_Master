import { randomBytes } from "node:crypto";

/** 5 characters, no look-alikes (0/O, 1/I). 32 symbols, so b % 32 is unbiased. */
export const ROOM_CODE_LENGTH = 5;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateRoomCode(): string {
  return [...randomBytes(ROOM_CODE_LENGTH)].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}
