import { useRouteError } from 'react-router-dom';

/**
 * `errorElement` for the app's one route. Without it, react-router catches every
 * render error inside RouterProvider and shows its own developer page
 * ("Unexpected Application Error!") with no way out, so RootErrorBoundary (the
 * reload button, copyable details and the crash report) never runs. Throwing
 * the error again hands it up to RootErrorBoundary.
 */
export function RouteErrorRethrow(): never {
    throw useRouteError();
}
