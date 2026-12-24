import admin from 'firebase-admin';

let initialized = false;

const getAdmin = () => {
    if (initialized) return admin;

    admin.initializeApp({
        credential: admin.credential.cert({
            projectId: process.env.FIREBASE_PROJECT_ID,
            privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        }),
    });

    initialized = true;
    return admin;
};

export interface FirebaseTokenPayload {
    uid: string;
    email: string;
    name: string;
}

/** Verifica cualquier ID token de Firebase (email/password o Google). */
export const verifyIdToken = async (idToken: string): Promise<FirebaseTokenPayload> => {
    try {
        const decoded = await getAdmin().auth().verifyIdToken(idToken);
        if (!decoded.email) throw new Error('Token has no email');
        return {
            uid: decoded.uid,
            email: decoded.email,
            name: decoded.name || decoded.email.split('@')[0],
        };
    } catch (err: any) {
        console.error('[Firebase] verifyIdToken failed:', err?.errorInfo?.code || err?.message);
        throw err;
    }
};

export interface PlatformAdminToken {
    uid: string;
    emailVerified: boolean;
    signInProvider: string;
    /** Segundos desde epoch en que la persona inició sesión (no cambia al renovar el token). */
    authTime: number;
}

/**
 * Token del panel de la plataforma. A diferencia de verifyIdToken, consulta a
 * Firebase para rechazar cuentas deshabilitadas y sesiones revocadas.
 */
export const verifyPlatformAdminToken = async (idToken: string): Promise<PlatformAdminToken> => {
    try {
        const decoded = await getAdmin().auth().verifyIdToken(idToken, true);
        return {
            uid: decoded.uid,
            emailVerified: decoded.email_verified === true,
            signInProvider: decoded.firebase.sign_in_provider,
            authTime: decoded.auth_time,
        };
    } catch (err: any) {
        console.error('[Firebase] verifyPlatformAdminToken failed:', err?.errorInfo?.code || err?.message);
        throw err;
    }
};

export type EmailVerification = 'verified' | 'unverified' | 'unknown';

const FIREBASE_BATCH = 100;
const FIREBASE_TIMEOUT_MS = 5_000;

/**
 * Si el correo de cada cuenta está verificado, según Firebase. El `isVerified` de
 * MongoDB no sirve: se guarda en true para toda cuenta nueva.
 *
 * Nunca falla: si Firebase no responde o no conoce la cuenta, queda 'unknown'.
 */
export const getEmailVerification = async (
    accounts: { id: string; email: string; googleUid?: string }[]
): Promise<Map<string, EmailVerification>> => {
    const result = new Map<string, EmailVerification>(accounts.map((a) => [a.id, 'unknown']));
    // Un solo correo mal escrito haría fallar la consulta entera
    const valid = accounts.filter((a) => a.googleUid || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email));

    for (let i = 0; i < valid.length; i += FIREBASE_BATCH) {
        const batch = valid.slice(i, i + FIREBASE_BATCH);
        let timer: NodeJS.Timeout | undefined;
        try {
            const { users } = await Promise.race([
                getAdmin().auth().getUsers(batch.map((a) => (a.googleUid ? { uid: a.googleUid } : { email: a.email }))),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error('timeout')), FIREBASE_TIMEOUT_MS);
                }),
            ]);
            // Por correo: si en Firebase la cuenta tiene otro, no dice nada del que guardamos
            const byEmail = new Map(users.map((u) => [u.email?.toLowerCase(), u.emailVerified]));
            batch.forEach((a) => {
                const verified = byEmail.get(a.email.toLowerCase());
                if (verified !== undefined) result.set(a.id, verified ? 'verified' : 'unverified');
            });
        } catch (err: any) {
            console.error('[Firebase] getUsers failed:', err?.errorInfo?.code || err?.message);
        } finally {
            clearTimeout(timer);
        }
    }
    return result;
};

/** Elimina una cuenta de Firebase por uid. Usado para revertir si el registro en MongoDB falla. */
export const deleteUser = async (uid: string): Promise<void> => {
    try {
        await getAdmin().auth().deleteUser(uid);
    } catch (err: any) {
        console.error('[Firebase] deleteUser failed for uid', uid, ':', err?.message);
    }
};

/** Comprueba si un email ya tiene cuenta en Firebase. */
export const checkEmailExists = async (email: string): Promise<boolean> => {
    try {
        await getAdmin().auth().getUserByEmail(email);
        return true;
    } catch {
        return false;
    }
};

// Alias para compatibilidad con código existente
export const verifyGoogleToken = verifyIdToken;

export const sendPushNotification = async (
    fcmToken: string,
    title: string,
    body: string,
    data?: Record<string, string>,
): Promise<void> => {
    await getAdmin().messaging().send({
        token: fcmToken,
        notification: { title, body },
        data,
        apns: { payload: { aps: { sound: 'default' } } },
        android: { priority: 'high' },
    });
};

export const sendMultiplePushNotifications = async (
    tokens: string[],
    title: string,
    body: string,
    data?: Record<string, string>,
): Promise<{ successCount: number; failureCount: number }> => {
    if (tokens.length === 0) return { successCount: 0, failureCount: 0 };
    const response = await getAdmin().messaging().sendEachForMulticast({
        tokens,
        notification: { title, body },
        data,
        apns: { payload: { aps: { sound: 'default' } } },
        android: { priority: 'high' },
    });
    return { successCount: response.successCount, failureCount: response.failureCount };
};
