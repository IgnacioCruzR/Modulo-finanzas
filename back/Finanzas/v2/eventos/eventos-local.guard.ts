import { CanActivate, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { esEntornoLocal } from '../entorno-local';

@Injectable()
export class EventosLocalGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  get habilitado(): boolean {
    return this.config.get('MOCK_AUTH_ENABLED') === 'true' && esEntornoLocal(this.config);
  }

  canActivate(): boolean {
    return this.habilitado;
  }
}
