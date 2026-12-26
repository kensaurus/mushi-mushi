/**
 * FILE: apps/admin/src/lib/pictureCheck.ts
 * PURPOSE: Which pictures a report takes, and what to say about the others. Pure, because the service
 *          worker (src/sw.ts) reads it too: there is no page there.
 */

/** @internal Exported for tests. Before it is made smaller (lib/reportPicture.ts). A phone's screenshot has 0.5 to 6 MB. */
export const MAX_PICTURE_BYTES = 25 * 1024 * 1024
/** Named one by one: with `image/*` an iPhone hands over a photo as HEIC, which other browsers can't open. */
export const PICTURE_ACCEPT = 'image/png,image/jpeg,image/webp'

const PICTURE_PROBLEMS = {
  type: 'This is not a picture we can take. Choose a PNG, JPEG or WebP picture.',
  size: 'This picture is too large. At most 25 MB.',
  empty: 'There is no picture any more: it was empty, already used, or shared more than an hour ago. Share it again, or choose it here.',
} as const
export type PictureProblem = keyof typeof PICTURE_PROBLEMS

export const pictureProblemText = (problem: PictureProblem): string => PICTURE_PROBLEMS[problem]

export function pictureProblem(file: { type: string; size: number }): PictureProblem | null {
  if (!PICTURE_ACCEPT.split(',').includes(file.type)) return 'type'
  if (file.size === 0) return 'empty'
  return file.size > MAX_PICTURE_BYTES ? 'size' : null
}
