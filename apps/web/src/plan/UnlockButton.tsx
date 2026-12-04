import { Link } from 'react-router-dom';
import { Button } from '@/ui';
import { UNLOCK_PATH } from './plan-format';

/**
 * The one way out of every free-plan lock and limit: a link to the unlock screen. Its words are
 * the same everywhere, so a user learns one button.
 *
 * @param size - Button size; `sm` inside a notice, `md` on its own.
 */
export function UnlockButton({ size = 'sm' }: { size?: 'sm' | 'md' }) {
  return (
    <Link to={UNLOCK_PATH} data-testid="unlock-button">
      <Button variant="primary" size={size}>Unlock with your own key</Button>
    </Link>
  );
}
