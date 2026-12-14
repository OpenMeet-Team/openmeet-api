import { ForbiddenException } from '@nestjs/common';

/**
 * The answer to an action that would write an AT Protocol record for a
 * person whose PDS refused the password OpenMeet holds for them. The action
 * is refused before anything is saved.
 *
 * 403, not 401: on a 401 the app signs the person out of OpenMeet.
 */
export class AtprotoSignInRequiredException extends ForbiddenException {
  constructor() {
    super(
      'OpenMeet can no longer sign in to your AT Protocol account, because its password or sign-in settings were changed outside OpenMeet. Use Connect AT Protocol Account on your profile, then try again. Nothing was saved.',
    );
  }
}
