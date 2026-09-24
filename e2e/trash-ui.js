import { expect } from '@playwright/test';

// Only generated fixture IDs supplied by the caller are eligible for cleanup.
// Legacy DELETE cleans active records; soft-removed payloads need their own
// explicitly permanent cleanup, without touching pre-existing removed photos.
export async function purgeOwnedRemoved(request, imageIds) {
  const owned = new Set(imageIds), entries = [];
  for (let offset = 0; ; offset += 200) {
    const response = await request.get(`/api/removed-images?offset=${offset}&limit=200`);
    expect(response.status()).toBe(200);
    const listing = await response.json();
    entries.push(...listing.items.filter(entry => owned.has(entry.image_id)));
    if (offset + 200 >= listing.total) break;
  }
  for (const entry of entries) {
    expect((await request.delete(`/api/removed-images/${entry.removal_id}`)).status()).toBe(204);
    const receipt = await request.get(`/api/removed-images/${entry.removal_id}`);
    expect(receipt.status()).toBe(200);
    expect((await receipt.json()).state).toBe('deleted');
  }
}
