import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { NoticeDto } from '@bm/shared';
import { NoticeCard } from './NoticeCard';

const baseNotice: NoticeDto = {
  id: '11111111-1111-4111-8111-111111111111',
  buildingId: '22222222-2222-4222-8222-222222222222',
  buildingName: 'Shanti Neer',
  title: 'Water supply off on Sunday',
  body: 'Please store water on Saturday night.',
  pinned: true,
  expiresAt: '2026-12-20T17:59:59.000Z',
  createdBy: {
    id: '33333333-3333-4333-8333-333333333333',
    fullName: 'Farhana Chowdhury',
  },
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

describe('NoticeCard', () => {
  it('renders pinned styling, metadata, and landlord menu actions including delete', () => {
    const onEdit = vi.fn();
    const onTogglePin = vi.fn();
    const onDelete = vi.fn();

    render(
      <NoticeCard
        notice={baseNotice}
        unitCount={12}
        canEdit
        canDelete
        onEdit={onEdit}
        onTogglePin={onTogglePin}
        onDelete={onDelete}
      />,
    );

    const card = screen.getByTestId(`notice-card-${baseNotice.id}`);
    expect(card).toHaveClass('notice--pinned');
    expect(screen.getAllByText('Pinned').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Shanti Neer · 12 flats/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`notice-actions-${baseNotice.id}`));
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Unpin' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledWith(baseNotice);
  });

  it('hides delete action for caretaker (canEdit=true, canDelete=false)', () => {
    render(
      <NoticeCard
        notice={{ ...baseNotice, pinned: false }}
        canEdit
        canDelete={false}
        onEdit={vi.fn()}
        onTogglePin={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId(`notice-actions-${baseNotice.id}`));
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Pin to top' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('hides action menu completely for tenant (canEdit=false, canDelete=false)', () => {
    render(<NoticeCard notice={baseNotice} />);
    expect(screen.queryByTestId(`notice-actions-${baseNotice.id}`)).not.toBeInTheDocument();
  });
});
