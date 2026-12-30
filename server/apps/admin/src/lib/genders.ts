import { gender, type Gender } from '@app/shared';

/**
 * The genders a form offers. The app knows women and men; the third is
 * left from before in old accounts and old audiences, and is offered only
 * where it is `chosen` already, so that a save does not drop it unseen.
 */
export const gendersOffered = (chosen: readonly Gender[] = []): Gender[] => gender.names.filter((name) => name !== 'nonbinary' || chosen.includes(name));
