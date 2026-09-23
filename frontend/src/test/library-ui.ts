import { fireEvent, screen } from '@testing-library/react';

// Open the real disclosure before interacting with advanced Catalog controls.
export function openLibraryFilters() {
  const button = screen.getByRole('button', { name: 'Filters' });
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
}
