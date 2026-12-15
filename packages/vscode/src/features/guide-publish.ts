/** The part of a document that decides whether a result may still be published. */
export interface PublishTarget {
  readonly isClosed: boolean;
  readonly version: number;
}

/**
 * Publishes what an awaited read produced, only if the document is still open and still at the version the read began
 * with: a document that closes (or changes) during the await keeps no findings behind (#391).
 */
export async function publishAfterRead<T>(
  doc: PublishTarget,
  read: Promise<T | undefined>,
  publish: (result: T) => void,
): Promise<boolean> {
  const version = doc.version;
  const result = await read;
  if (result === undefined || doc.isClosed || doc.version !== version) return false;
  publish(result);
  return true;
}
