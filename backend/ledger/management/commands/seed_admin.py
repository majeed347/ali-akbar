import os
from django.core.management.base import BaseCommand
from ledger.models import AppUser


class Command(BaseCommand):
    help = 'Creates or updates the initial Admin account from environment variables.'

    def handle(self, *args, **options):
        phone = os.environ.get('INITIAL_ADMIN_PHONE', 'admin').strip()
        name = os.environ.get('INITIAL_ADMIN_NAME', 'System Admin').strip()
        password = os.environ.get('INITIAL_ADMIN_PASSWORD', '').strip()
        if not password:
            self.stderr.write(self.style.ERROR('INITIAL_ADMIN_PASSWORD must be set in .env before seeding admin.'))
            return

        existing = AppUser.objects.filter(role='admin').first()
        if existing:
            existing.phone = phone
            existing.name = name
            existing.set_password(password)
            existing.active = True
            existing.save()
            self.stdout.write(self.style.SUCCESS(f'Updated Admin account ({phone})'))
            return

        AppUser.objects.create_superuser(phone=phone, name=name, password=password)
        self.stdout.write(self.style.SUCCESS(f'Created Admin account ({phone})'))
