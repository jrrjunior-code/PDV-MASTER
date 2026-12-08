// Dummy Supabase client to avoid build errors
// The application is now using the local backend API
export const supabase = {
    auth: {
        signInWithPassword: async () => ({ data: { user: null }, error: new Error('Supabase is disabled. Using local backend.') }),
        signOut: async () => ({ error: null }),
        getUser: async () => ({ data: { user: null }, error: null }),
    },
    from: () => ({
        select: () => ({
            eq: () => ({
                single: async () => ({ data: null, error: null }),
                maybeSingle: async () => ({ data: null, error: null }),
            }),
            order: () => ({
                limit: async () => ({ data: [], error: null }),
            }),
        }),
        insert: async () => ({ data: null, error: null }),
        upsert: async () => ({ data: null, error: null }),
        update: async () => ({ data: null, error: null }),
        delete: async () => ({ data: null, error: null }),
    }),
    storage: {
        from: () => ({
            upload: async () => ({ data: null, error: null }),
            getPublicUrl: () => ({ data: { publicUrl: '' } }),
        }),
    },
    rpc: async () => ({ data: null, error: null }),
};
