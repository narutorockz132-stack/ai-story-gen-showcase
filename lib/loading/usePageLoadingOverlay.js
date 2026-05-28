import { useEffect, useMemo } from 'react';
import { useLoadingOverlay } from '../../pages/_app';

export function usePageLoadingOverlay(active, config) {
  const { showLoadingOverlay, hideLoadingOverlay } = useLoadingOverlay();
  const configKey = useMemo(() => JSON.stringify(config || {}), [config]);

  useEffect(() => {
    if (active) {
      showLoadingOverlay({ ...(config && typeof config === 'object' ? config : {}), routeTransition: false });
      return undefined;
    }

    hideLoadingOverlay();
    return undefined;
  }, [active, configKey, hideLoadingOverlay, showLoadingOverlay]);
}