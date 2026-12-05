using Microsoft.EntityFrameworkCore;
using static QueryDoctor.SqlCommenter.EFCore.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

/// <summary>
/// Lazy loading through EF Core's proxies, the N+1 case: the load runs when the app touches the
/// navigation, inside the generated proxy, and names the line that touched it.
/// </summary>
[Collection(Name)]
public sealed class LazyLoadingEndToEndTests : IDisposable
{
    private readonly LazyShopContext _db = null!;

    public LazyLoadingEndToEndTests()
    {
        if (Target is null) return;
        var options = new DbContextOptionsBuilder<LazyShopContext>().UseNpgsql(ConnectionString.Value).UseLazyLoadingProxies();
        options.AddSqlCommenter();
        _db = new LazyShopContext(options.Options);
        Fresh();
    }

    public void Dispose() => _db?.Dispose();

    [PostgresFact]
    public void TouchingAReferenceNamesTheLineThatTouchedIt()
    {
        var order = _db.Orders.Single(o => o.Id == 3);

        var line = Line() + 1;
        var name = order.Customer.Name;

        Assert.Equal("b", name);
        AssertCallSite(ReadTags(Recorded("FROM sqlc_ef_customer")), ThisFile(), line,
            "LazyLoadingEndToEndTests.TouchingAReferenceNamesTheLineThatTouchedIt");
    }

    [PostgresFact]
    public void TouchingACollectionInALoopNamesTheLineInTheLoop()
    {
        var totals = new List<int>();
        var line = 0;
        foreach (var customer in _db.Customers.OrderBy(c => c.Id).ToList())
        {
            line = Line() + 1;
            totals.Add(customer.Orders.Sum(o => o.Total));
        }

        Assert.Equal([30, 30], totals);
        AssertCallSite(ReadTags(Recorded("FROM sqlc_ef_order")), ThisFile(), line,
            "LazyLoadingEndToEndTests.TouchingACollectionInALoopNamesTheLineInTheLoop");
    }
}

public class LazyShopContext(DbContextOptions<LazyShopContext> options) : DbContext(options)
{
    public DbSet<LazyCustomer> Customers => Set<LazyCustomer>();

    public DbSet<LazyOrder> Orders => Set<LazyOrder>();

    protected override void OnModelCreating(ModelBuilder model)
    {
        model.Entity<LazyCustomer>(customer =>
        {
            customer.ToTable("sqlc_ef_customer");
            customer.Property(c => c.Id).HasColumnName("id");
            customer.Property(c => c.Name).HasColumnName("name");
        });
        model.Entity<LazyOrder>(order =>
        {
            order.ToTable("sqlc_ef_order");
            order.Property(o => o.Id).HasColumnName("id");
            order.Property(o => o.CustomerId).HasColumnName("customer_id");
            order.Property(o => o.Total).HasColumnName("total");
            order.HasOne(o => o.Customer).WithMany(c => c.Orders).HasForeignKey(o => o.CustomerId);
        });
    }
}

public class LazyCustomer
{
    public virtual int Id { get; set; }

    public virtual string Name { get; set; } = "";

    public virtual ICollection<LazyOrder> Orders { get; set; } = [];
}

public class LazyOrder
{
    public virtual int Id { get; set; }

    public virtual int CustomerId { get; set; }

    public virtual int Total { get; set; }

    public virtual LazyCustomer Customer { get; set; } = null!;
}
