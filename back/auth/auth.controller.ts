import { Body, Controller, Get, Header, HttpCode, Post, Req } from '@nestjs/common';
import { AuthService } from './auth.service';
import { LoginDto } from './login.dto';
import { Public } from './public.decorator';
import { Roles } from './roles.decorator';
import { Role } from './roles.enum';

@Controller(['auth', 'api/auth'])
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @Get('me')
  @Roles(Role.ADMIN, Role.CAJERO)
  @Header('Cache-Control', 'no-store')
  me(@Req() req: { user: { id: number; username: string; role: Role } }) {
    const { id, username, role } = req.user;
    return { id, username, role };
  }
}
