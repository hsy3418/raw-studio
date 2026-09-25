import type { RemovalStatus, RemoveRequest } from '../trash-types';
export async function removalReceipt(image_id: string, request: RemoveRequest): Promise<RemovalStatus> {
  return { removal_id: request.removal_id, image_id, state: 'removed' };
}
export function removalResponse(url: string, init?: RequestInit): Response {
  const request = JSON.parse(init?.body as string) as RemoveRequest;
  return new Response(JSON.stringify({ removal_id: request.removal_id, image_id: url.split('/')[3], state: 'removed' }));
}
