import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import AssessmentAccessControl from './AssessmentAccessControl';

const authState = vi.hoisted(() => ({
  user: { id: 'current-user' } as { id: string } | null,
  isAdmin: false,
  isOwner: false,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => authState,
}));

const render = (
  requiredAccess: 'view' | 'edit' | 'take',
  status: 'draft' | 'published' | 'archived' = 'draft',
) => renderToStaticMarkup(
  <MemoryRouter>
    <AssessmentAccessControl
      assessment={{ id: 'assessment-1', status, created_by: 'another-user' }}
      requiredAccess={requiredAccess}
    >
      <div>Assessment editor</div>
    </AssessmentAccessControl>
  </MemoryRouter>,
);

describe('AssessmentAccessControl', () => {
  it('allows an admin to edit an assessment created by someone else', () => {
    authState.user = { id: 'hannah-user' };
    authState.isAdmin = true;
    authState.isOwner = false;

    const html = render('edit');

    expect(html).toContain('Assessment editor');
    expect(html).not.toContain("You don't have permission to edit this assessment");
  });

  it('allows an admin to preview another creator’s draft assessment', () => {
    authState.user = { id: 'hannah-user' };
    authState.isAdmin = true;
    authState.isOwner = false;

    expect(render('view')).toContain('Assessment editor');
  });

  it('continues to deny edit access to a non-admin who did not create the assessment', () => {
    authState.user = { id: 'other-user' };
    authState.isAdmin = false;
    authState.isOwner = false;

    const html = render('edit');

    expect(html).not.toContain('Assessment editor');
    expect(html).toContain('Only the assessment creator, admins or owners can make changes.');
  });
});
