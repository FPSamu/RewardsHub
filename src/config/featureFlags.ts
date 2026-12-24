import { FlagDefinition } from '../models/featureFlag.model';

/**
 * Valores de fábrica de cada función. Se usan mientras la función no se haya
 * editado desde el panel y cuando la base de datos no responde en frío.
 *
 * Al agregar una función al código, agrégala aquí; al quitarla, quítala de aquí
 * y de la colección `featureFlags`.
 */
const base: Omit<FlagDefinition, 'key' | 'description' | 'enabled' | 'apps'> = {
    platforms: ['ios', 'android'],
    minVersion: null,
    audience: 'everyone',
    userIds: [],
    businessIds: [],
    percentage: 0,
    reviewBy: null,
};

export const DEFAULT_FLAGS: readonly FlagDefinition[] = [
    {
        ...base,
        key: 'daily_engagement_push',
        description: 'Push genérico que reciben cada día los usuarios de la app de clientes',
        enabled: true,
        apps: ['server'],
    },
    {
        ...base,
        key: 'business_campaigns',
        description: 'Campañas de notificaciones de los negocios a sus clientes',
        enabled: false,
        apps: ['business_app', 'web', 'server'],
    },
    {
        ...base,
        key: 'notification_center',
        description: 'Ícono y lista de notificaciones en la app de clientes y la web',
        enabled: false,
        apps: ['client_app', 'web'],
    },
];
