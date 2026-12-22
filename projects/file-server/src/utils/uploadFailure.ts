import { isNodeErrorCode } from "./nodeError"

/**
 * Maps the fs errors a caller can fix to a reason, or null for any other error.
 *
 * Why not return `error.message`: Node puts the absolute server path in it.
 */
export function mapUploadError(error: unknown): string | null {
  if (isNodeErrorCode(error, "EEXIST") || isNodeErrorCode(error, "ENOTDIR")) {
    return "Parent path is not a directory"
  }
  if (isNodeErrorCode(error, "EISDIR")) {
    return "A directory with the same name already exists"
  }
  if (isNodeErrorCode(error, "ENAMETOOLONG")) {
    return "Name is too long"
  }
  return null
}
