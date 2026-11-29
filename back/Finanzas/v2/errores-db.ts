import { BadRequestException, ConflictException, HttpException, InternalServerErrorException, Logger } from '@nestjs/common';

/** Traduce errores de PostgreSQL al contrato HTTP de Finanzas (400/409/500). */
export async function conErroresDb<T>(logger: Logger, action: () => Promise<T>): Promise<T> {
  try { return await action(); } catch (error: unknown) {
    if (error instanceof HttpException) throw error;
    const pg = error as { code?: string; message?: string; driverError?: { code?: string; message?: string } };
    const code = pg.driverError?.code ?? pg.code;
    if (code === '23505') throw new ConflictException('Ya existe un registro con esa referencia.');
    if (code === '23503') throw new BadRequestException('La referencia interna no existe.');
    if (['23514', '23502', '22003', '22007', '22008', '22P02'].includes(code ?? '')) throw new BadRequestException('Los datos no cumplen las restricciones de la base.');
    if (code === 'P0001') throw new ConflictException(pg.driverError?.message ?? pg.message ?? 'Operación no permitida.');
    logger.error('Error de base de datos (' + (code ?? 'sin código') + ').');
    throw new InternalServerErrorException('No se pudo completar la operación.');
  }
}
