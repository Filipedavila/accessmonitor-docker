/** Also used by the tracer, which runs before Nest loads the env file. */
export const ENV_FILE_PATH = `.env.${process.env.NODE_ENV === 'production' ? 'prod' : 'dev'}`;
