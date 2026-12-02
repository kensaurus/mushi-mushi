/**
 * FILE: apps/admin/src/lib/dataLocation.ts
 * PURPOSE: Where this console's data is stored, in plain words (DPA review G-09).
 *
 * Mushi Cloud runs one database and one file store, in Tokyo (AWS
 * ap-northeast-1). The old per-project region pin (us / eu / jp) changed no
 * storage, so the console no longer shows it as if it did. A self-hosted
 * console stores data wherever its operator runs Postgres and storage.
 */
import { checkEnv } from './env'

export interface DataLocation {
  /** Short value for a stat tile. */
  short: string
  /** One sentence for a tooltip or a card. */
  long: string
}

export const CLOUD_DATA_LOCATION: DataLocation = {
  short: 'Tokyo',
  long: 'Stored in Tokyo, Japan (AWS ap-northeast-1). Region choice is not offered.',
}

export const SELF_HOSTED_DATA_LOCATION: DataLocation = {
  short: 'Self-hosted',
  long: 'Stored wherever you run this instance’s database and file storage.',
}

export function dataLocation(): DataLocation {
  return checkEnv().mode === 'cloud' ? CLOUD_DATA_LOCATION : SELF_HOSTED_DATA_LOCATION
}
