import { permissionsOf } from './permissions.js';

describe('permissionsOf', () => {
  it('adds up the permissions of every role, without repeats', () => {
    expect(permissionsOf(['Terapeuta', 'Dirección', 'Dirección'])).toEqual([
      'team.invite',
      'team.view',
    ]);
  });

  it('a role without permissions gives none', () => {
    expect(permissionsOf(['Terapeuta'])).toEqual([]);
  });
});
